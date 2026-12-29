// ============================================================================
// 原生连接器意图判据 — 单一真源（N-FG-CONNECTOR-TOOLS）
// ----------------------------------------------------------------------------
// 「本轮输入命中连接器意图 × 设置里启用 × registry 就绪」→ 该连接器的读写工具名。
// 两个消费方共用，判据/正则只允许存在这一份：
//   1. agent/runtime/contextAssembly/deferredToolPreload.ts —— deferred 预载；
//   2. app/sessionCommandCenterBrain.ts —— 文字前台 per-turn allowlist 扩展
//      （ADR-059 修订：连接器工具按轮进面，不做 schema 常驻声明，防前缀缓存打掉）。
// ============================================================================

import { MAILBOX_CONNECTOR_ID } from '../../shared/constants';
import type { Message } from '../../shared/contract/message';
import type { ToolCall } from '../../shared/contract/tool';
import { isScheduleTaskChatIntent } from '../app/scheduleTaskChatIntent';
import { CONNECTOR_TOOL_NAMES } from '../../shared/contract/workbenchTools';
import { explicitNativeConnectorIntent, type NativeConnectorIntentId } from '../../shared/nativeConnectorIntent';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { isCoreToolName } from '../services/toolSearch/deferredTools';
import { createLogger } from '../services/infra/logger';
import { getMailboxStore } from './mailbox/store';
import { getConnectorRegistry } from './registry';
import { getConfigService } from '../services/core/configService';
import { classifyAgendaTurn, OTHER_TARGET_RE } from './calendarAgendaIntent';

const logger = createLogger('ContextAssembly');

export interface NativeConnectorIntentInput {
  /** 本轮用户输入（最新一条 user 消息或前台 prompt 原文）。 */
  userText: string;
  signals?: Partial<Record<NativeConnectorIntentId | 'newTopic', boolean>>;
  /** Attended session history before this user message; never an authorization grant. */
  priorMessages?: readonly (
    Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility' | 'source' | 'metadata'>
    & { readonly toolCalls?: readonly Pick<ToolCall, 'name'>[] }
  )[];
  /**
   * 用户本轮手选的连接器（web 工作台 toolScope.allowedConnectorIds）。
   * 非空 = 显式收窄：不在其中的连接器不追加。文字前台无手选时传 undefined。
   */
  allowedConnectorIds?: readonly string[];
}

// Carry the previous connector intent only for a short, attended correction/continuation that names
// no other target: a correction cue or a date/time token. Topic changes stop the carry; a unique
// prior connector is required, so ambiguous multi-connector turns do not guess a target.
const FOLLOWUP_MAX_CHARS = 80;
// 通用词（add/do/please/ok/okay/吧/帮我）刻意不进 cue：它们命中的短句大多是无关话题
// （"帮我翻译这句话"/"please summarize this"/"好吧"），继承连接器工具会白打掉前缀缓存。
const FOLLOWUP_CUE_RE = /\b(?:make|move|change|reschedule|set|create|send|save|try|delete|cancel|instead|again|retry)\b|改|换|设|建|创|发|存|删|取消|再|重新|重试|再试/iu;
const FOLLOWUP_TIME_RE = /\d\s*(?:[:：]\d|点|時|时|号|日|月|am\b|pm\b|st\b|nd\b|rd\b|th\b)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d|\bnoon\b|上午|下午|晚上|中午|今晚/iu;
// 整句只是应承（ok/okay/please/好/行/嗯…可带 吧/呀 等语气词与标点）：既不是话题切换也不是纠错。
// 当前轮是纯应答时仍不继承（上面 FOLLOWUP_CUE_RE 已把通用词除名）；但回溯找上一轮连接器
// 意图时要跳过它——否则「日历轮 → 好吧 → 改到下午4点」会在应答句上断链，修正句拿不到
// 连接器工具，改期调用直接 TOOL_DISABLED_FOR_RUN。锚定整句，长句/换题句不会误中。
// ponytail: 收尾标点只收 , ， . ! ！ 。 ~ ～ ? ？ …；顿号、括号、emoji 不再往里加，是这条白名单的天花板。
const FOLLOWUP_ACK_RE = /^(?:ok|okay|sure|fine|please|yes|yeah|got it|好|好的|好嘞|行|可以|嗯|嗯嗯|哦|噢|明白|收到|了解|对|是的)(?:吧|呀|啦|哦|噢|诶)?[\s,，.!！。~～?？…]*$/iu;

// Resuming a read exposes only the previous connector's read tool. The executor
// still needs consent. A bare acknowledgement never supplies a read intent.
const READ_CONTINUATION = /^(?:(?:ok(?:ay)?|yes|please)[,，! ]+)?(?:go ahead and )?(?:read|view|show) (?:it|them|those)[.!?]*$|^(?:好(?:的)?[，, ]*)?(?:继续|可以)(?:查看|读取|看)(?:吧|一下)?[。！]*$/iu;

// Withholds the fresh-read rule when the turn may also change the calendar. A missed verb is
// harmless: the rule is then attached next to the write tools, which stay available either way.
const CALENDAR_CHANGE_RE = /(?:取消|改(?!天)|推迟)(?!了[吗没])|删|占(?:一|个|上)|换|挪|移[到动]|延[后期]|顺延|提前(?!了[吗没])|[新创]建|建(?:一|个|立)|添加|(?<!参)加(?:一|个|上|到)|(?<!预)约(?![会了好])|预?订(?:一|个)|安排(?:一|个|在|到)|排(?:一|个)|更新(?=[到为成一])|变[到成]|\b(?:cancel|delete|remove|move|reschedule|postpone|change|update|edit|create|add|book|invite|set\s+up|schedule\s+(?:a|an|the|it|this|that|another))\b/iu;
const CALENDAR_TOOL_NAMES: ReadonlySet<string> = new Set(CONNECTOR_TOOL_NAMES.calendar);

function isConnectorFollowup(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= FOLLOWUP_MAX_CHARS
    && !OTHER_TARGET_RE.test(trimmed) && !isScheduleTaskChatIntent(trimmed)
    && (READ_CONTINUATION.test(trimmed) || FOLLOWUP_CUE_RE.test(trimmed) || FOLLOWUP_TIME_RE.test(trimmed));
}

function explicitConnectorIntent(userText: string): string[] {
  return explicitNativeConnectorIntent(userText, isScheduleTaskChatIntent(userText));
}

type PriorMessage = NonNullable<NativeConnectorIntentInput['priorMessages']>[number];

function isLiveMessage(message: PriorMessage): boolean {
  return !message.isMeta && message.visibility !== 'rewound';
}

function isRealUserMessage(message: PriorMessage): boolean {
  return message.role === 'user'
    && isLiveMessage(message)
    && !message.metadata?.relayedInput
    && !message.metadata?.automation
    && !message.metadata?.memoryTainted
    && (!message.source || message.source === 'user');
}

function hasPriorCalendarUse(priorMessages: NativeConnectorIntentInput['priorMessages']): boolean {
  return !!priorMessages?.some((message) => (
    message.role === 'assistant'
      ? isLiveMessage(message) && message.toolCalls?.some((call) => CALENDAR_TOOL_NAMES.has(call.name))
      : isRealUserMessage(message) && explicitConnectorIntent(extractUserRequest(message.content)).includes('calendar')
  ));
}

/** A bare day ("那周五呢？") repeats the previous request, so it is a read only when that one was. */
function repeatsCalendarRead(priorMessages: NativeConnectorIntentInput['priorMessages']): boolean {
  const history = priorMessages ?? [];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (!isRealUserMessage(message)) continue;
    const content = extractUserRequest(message.content).trim();
    const agenda = classifyAgendaTurn(content);
    if (agenda === 'date' || FOLLOWUP_ACK_RE.test(content)) continue;
    return (!!agenda || explicitConnectorIntent(content).includes('calendar')) && !CALENDAR_CHANGE_RE.test(content);
  }
  return false;
}

interface TurnConnectorIntent {
  connectorIds: string[];
  /** Added by an agenda question: expose the calendar read tool, never its write tools. */
  calendarReadOnly: boolean;
  /** Earlier calendar results in this chat must not answer this turn. */
  freshCalendarRead: boolean;
}

/**
 * Three separate decisions, each wrong in its harmless direction:
 *   - add the read tool whenever the turn asks about the agenda;
 *   - leave write tools out only when the turn is a complete agenda question and nothing more;
 *   - require a fresh read unless the turn may also change the calendar.
 */
function connectorIntent(input: NativeConnectorIntentInput): TurnConnectorIntent {
  const text = extractUserRequest(input.userText).trim();
  const current = explicitConnectorIntent(text);
  const isScheduleTask = isScheduleTaskChatIntent(text);
  const calendarInUse = !isScheduleTask && hasPriorCalendarUse(input.priorMessages);
  const mayChange = CALENDAR_CHANGE_RE.test(text);
  if (current.includes('calendar')) {
    return { connectorIds: current, calendarReadOnly: false, freshCalendarRead: calendarInUse && !mayChange };
  }
  const turn = calendarInUse ? classifyAgendaTurn(text) : null;
  // A bare day may also complete a change ("明天下午？"), so it can add the read tool but never narrows.
  const agenda = turn === 'date'
    ? (!input.signals?.newTopic && repeatsCalendarRead(input.priorMessages) && 'mixed')
    : turn;
  if (agenda === 'only' && !current.length) {
    return { connectorIds: ['calendar'], calendarReadOnly: true, freshCalendarRead: true };
  }
  const others = current.length ? current : carriedConnectorIntent(input);
  if (!agenda) return { connectorIds: others, calendarReadOnly: false, freshCalendarRead: false };
  if (others.includes('calendar')) {
    return { connectorIds: others, calendarReadOnly: false, freshCalendarRead: !mayChange };
  }
  return { connectorIds: [...others, 'calendar'], calendarReadOnly: true, freshCalendarRead: true };
}

function resolveConnectorIntent(input: NativeConnectorIntentInput): TurnConnectorIntent & { userText: string } {
  const ids: NativeConnectorIntentId[] = ['reminders', 'mail', 'calendar'];
  // Deferred preload sees model-facing blocks such as <calendar_fresh_read>.
  // Match the same user request as the foreground allowlist, including read continuations.
  const userText = extractUserRequest(input.userText);
  const explicit = explicitConnectorIntent(userText.trim());
  const fallback = connectorIntent(input);
  // A correction or agenda follow-up can refer back past several turns. A classifier
  // with a shorter context must not substitute a different target or veto it.
  const inherited = fallback.connectorIds.length > 0 && explicit.length === 0;
  const connectorIds = input.signals && !inherited
    ? ids.filter((id) => (
      (id === 'calendar' && fallback.calendarReadOnly)
        ? true
        : (input.signals?.[id] ?? fallback.connectorIds.includes(id))
    ))
    : fallback.connectorIds;
  return {
    userText,
    connectorIds,
    calendarReadOnly: fallback.calendarReadOnly,
    freshCalendarRead: fallback.freshCalendarRead && connectorIds.includes('calendar'),
  };
}

/** The chat already used the calendar and this turn asks about it again, so it must be read live. */
export function shouldRequireFreshCalendarRead(
  userText: string,
  priorMessages?: NativeConnectorIntentInput['priorMessages'],
  signals?: NativeConnectorIntentInput['signals'],
): boolean {
  return resolveConnectorIntent({ userText, priorMessages, signals }).freshCalendarRead;
}

function carriedConnectorIntent(input: NativeConnectorIntentInput): string[] {
  if (input.signals?.newTopic || !isConnectorFollowup(extractUserRequest(input.userText))) return [];
  const history = input.priorMessages ?? [];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (!isRealUserMessage(message)) continue;
    const content = extractUserRequest(message.content);
    const prior = explicitConnectorIntent(content);
    if (prior.length) return prior.length === 1 ? prior : [];
    if (!isConnectorFollowup(content) && !FOLLOWUP_ACK_RE.test(content.trim())) break;
  }
  return [];
}

/**
 * 意图 × 启用 × 就绪 → 连接器工具名（core 工具除外，它们本就常驻）。
 * 无意图命中时零副作用（不触 configService/registry），无关轮次的前缀缓存不受影响。
 * unchecked（重启后未探测）和 Reminders/Mail 的 awaiting_permission（等待授权）仍算可用，
 * 由执行层在重试时核对授权。未启用、未注册，或 Reminders/Mail 授权被拒
 * （以及 Mail 上次探测超时）时，只放读工具，让调用方刷新状态或拿到对应连接器指引。
 */
export function getNativeConnectorToolNamesForIntent(input: NativeConnectorIntentInput): string[] {
  const { userText, connectorIds: matched, calendarReadOnly } = resolveConnectorIntent(input);
  if (matched.length === 0) return [];

  let enabledNative: readonly string[] = [];
  try {
    enabledNative = getConfigService().getSettings().connectors?.enabledNative ?? [];
  } catch (error) {
    logger.warn('[ContextAssembly] Native connector preload skipped (reason: config-unavailable)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const scoped = input.allowedConnectorIds ?? [];
  const registry = getConnectorRegistry();
  const tools: string[] = [];
  // 未启用/未注册：只放读工具（各连接器清单首项），让模型调用后拿到「未连接，可在连接器页打开」
  // 的工具结果并转述，而不是在零信号下拿别处数据答「今天没有日程」。写工具一律不放。
  const exposeReadToolOnly = (connectorId: string): void => {
    const readTool = CONNECTOR_TOOL_NAMES[connectorId]?.[0];
    if (readTool && !isCoreToolName(readTool)) tools.push(readTool);
  };
  for (const connectorId of matched) {
    if (scoped.length > 0 && !scoped.includes(connectorId)) continue;
    if (connectorId === 'mail' && registry.get(MAILBOX_CONNECTOR_ID)?.id === MAILBOX_CONNECTOR_ID) {
      try {
        const store = getMailboxStore();
        const account = store.loadAccount();
        if (account && !account.needsReconnect && store.loadAuthCode()) {
          const native = enabledNative.includes(connectorId) ? registry.get(connectorId)?.getCachedStatus?.() : undefined;
          if (!enabledNative.includes(connectorId) || !registry.get(connectorId) || native?.readiness === 'failed'
            || native?.readiness === 'unavailable') {
            exposeReadToolOnly(connectorId);
            tools.push('mail_send');
            continue;
          }
        }
      } catch {
        logger.warn('[ContextAssembly] Direct mailbox status unavailable');
      }
    }
    if (!enabledNative.includes(connectorId)) {
      logger.warn(`[ContextAssembly] Native connector not enabled, exposing read tool only (reason: not-enabled): ${connectorId}`);
      exposeReadToolOnly(connectorId);
      continue;
    }
    const connector = registry.get(connectorId);
    if (!connector) {
      logger.warn(`[ContextAssembly] Enabled native connector missing from registry, exposing read tool only (reason: not-registered): ${connectorId}`);
      exposeReadToolOnly(connectorId);
      continue;
    }
    const status = connector.getCachedStatus?.();
    const readiness = status?.readiness;
    const supportsPermissionRetry = connectorId === 'mail' || connectorId === 'reminders';
    if (
      readiness === 'failed' && (
        (supportsPermissionRetry && status?.errorCode === 'not_authorized')
        || (connectorId === 'mail' && status?.detailCode === 'timeout')
      )
    ) {
      exposeReadToolOnly(connectorId);
      continue;
    }
    const awaitingPermission = supportsPermissionRetry && status?.detailCode === 'awaiting_permission';
    if ((readiness === 'failed' && !awaitingPermission) || readiness === 'unavailable') {
      logger.warn(`[ContextAssembly] Enabled native connector not preloaded (reason: readiness-${readiness}): ${connectorId}`);
      continue;
    }
    if ((calendarReadOnly && connectorId === 'calendar') || READ_CONTINUATION.test(userText.trim())) {
      exposeReadToolOnly(connectorId);
      continue;
    }
    for (const toolName of CONNECTOR_TOOL_NAMES[connectorId] ?? []) {
      if (!isCoreToolName(toolName)) tools.push(toolName);
    }
  }
  return tools;
}
