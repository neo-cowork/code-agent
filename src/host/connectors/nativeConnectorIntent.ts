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
import { explicitNativeConnectorIntent } from '../../shared/nativeConnectorIntent';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { isCoreToolName } from '../services/toolSearch/deferredTools';
import { createLogger } from '../services/infra/logger';
import { getMailboxStore } from './mailbox/store';
import { getConnectorRegistry } from './registry';
import { getConfigService } from '../services/core/configService';

const logger = createLogger('ContextAssembly');

export interface NativeConnectorIntentInput {
  /** 本轮用户输入（最新一条 user 消息或前台 prompt 原文）。 */
  userText: string;
  /** Attended session history before this user message; never an authorization grant. */
  priorMessages?: readonly (
    Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility' | 'source'>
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
const OTHER_TARGET_RE = /\b(?:file|folder|report|spreadsheet|document|code|function|website|image|video)\b|文件|文件夹|报告|表格|代码|函数|网页|图片|视频/iu;
// 整句只是应承（ok/okay/please/好/行/嗯…可带 吧/呀 等语气词与标点）：既不是话题切换也不是纠错。
// 当前轮是纯应答时仍不继承（上面 FOLLOWUP_CUE_RE 已把通用词除名）；但回溯找上一轮连接器
// 意图时要跳过它——否则「日历轮 → 好吧 → 改到下午4点」会在应答句上断链，修正句拿不到
// 连接器工具，改期调用直接 TOOL_DISABLED_FOR_RUN。锚定整句，长句/换题句不会误中。
// ponytail: 收尾标点只收 , ， . ! ！ 。 ~ ～ ? ？ …；顿号、括号、emoji 不再往里加，是这条白名单的天花板。
const FOLLOWUP_ACK_RE = /^(?:ok|okay|sure|fine|please|yes|yeah|got it|好|好的|好嘞|行|可以|嗯|嗯嗯|哦|噢|明白|收到|了解|对|是的)(?:吧|呀|啦|哦|噢|诶)?[\s,，.!！。~～?？…]*$/iu;

// Resuming a read exposes only the previous connector's read tool. The executor
// still needs consent. A bare acknowledgement never supplies a read intent.
const READ_CONTINUATION = /^(?:(?:ok(?:ay)?|yes|please)[,，! ]+)?(?:go ahead and )?(?:read|view|show) (?:it|them|those)[.!?]*$|^(?:好(?:的)?[，, ]*)?(?:继续|可以)(?:查看|读取|看)(?:吧|一下)?[。！]*$/iu;

// Agenda questions (Chinese & English) about what is planned, free/busy, or meetings
// for a day/period. Only active after this chat has already used the calendar, and
// only ever exposes the read-only `calendar` tool.
const AGENDA_ARRANGE_ACTION_ZH_RE = /安排(?:一下|下|一个|个|好|份)/u;
const AGENDA_TIME_ZH_RE = /今天|今日|明天|明日|后天|大后天|昨天|前天|(?:这个?|本|上个?|下{1,2}个?)?(?:星期[一二三四五六日天]|周[一二三四五六日天末]|礼拜[一二三四五六日天])|本周|这周|下周|下下周|这星期|下星期|本月|这个月|下个月|今早|明早|今晚|明晚|上午|下午|晚上|中午|傍晚|这几天|接下来几天|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}\s*[号日]|\d{1,3}\s*天后/u;
const AGENDA_QUERY_ZH_RE = /(?:有什么|有哪些|有没有|有啥|有几个?|有几场|排了什么|排了哪些|都有些什么|都有什么|都有哪些)[^，。,.;；\n]{0,6}(?:安排|事|事情|会|会议|活动|约会|预约|计划|行程)|(?:看(?:一下|看|下)|查(?:一下|查|下))[^，。,.;；\n]{0,10}(?:的)?(?:安排|行程|会议)|(?:的)?(?:安排|行程|会议)(?:是什么|有哪些|有什么|怎么排|多不多|满不满|吗)|有(?:会|会议|约会|预约)吗|忙不忙|很忙吗|忙吗|有空吗|有空没有|有没有空|有时间吗|有没有时间|空不空|空闲吗/u;

// A whole utterance that is only a dated agenda noun phrase ("那大后天的安排呢"). Both ends are
// anchored on purpose: with a verb in front ("安排明天的会议", "总结一下昨天的会议") it is not a
// lookup. Clock times are not in the vocabulary, so "明天下午3点的会议" stays with follow-up carry.
const AGENDA_NOUN_PHRASE_ZH_RE = new RegExp(
  `^那?(?:我的?)?\\s*(?:${AGENDA_TIME_ZH_RE.source})(?:(?:\\s*[和到至])?\\s*(?:${AGENDA_TIME_ZH_RE.source})){0,2}\\s*(?:我?的\\s*)?(?:(?:会议|行程)?安排|行程|会议)[呢呀啊]?$`,
  'u',
);
const AGENDA_QUERY_PARTICLE_ZH_RE = /^[呢呀啊吗]?$/u;
// Words that may precede a query without adding a second request: greetings, asking phrases,
// pronouns, dates and clock times. Anything else ("把明天的会取消，…") makes it a compound turn.
const AGENDA_LEAD_IN_ZH_RE = new RegExp(
  `[\\s,，、]|${AGENDA_TIME_ZH_RE.source}|\\d{1,2}\\s*[点时:：]\\s*(?:\\d{1,2}\\s*分?|半|一刻)?|[一二三四五六七八九十两]{1,3}点半?|你好|您好|谢谢|好的|好|行|嗯|哦|那么|那|对了|另外|顺便|还有|所以|然后|请问|请|麻烦|帮我|帮忙|给我|告诉我|想知道|想问|问一下|问下|看一下|看下|看看|查一下|查下|查查|看|查|确认一下|确认|我们|我|你|的|再|重新|还|都|到底|现在|是不是|会不会|整天|全天|之间|左右|之前|之后|以后|前|后|到|至|和|呢|呀|啊`,
  'gu',
);

const AGENDA_TIME_EN_RE = /\b(?:today|tomorrow|tonight|yesterday|the\s+day\s+after\s+tomorrow|in\s+(?:\d+|one|two|three|four|five|six|seven)\s+days?|this\s+(?:morning|afternoon|evening|week|weekend|month)|next\s+(?:week|weekend|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2})\b/i;
const AGENDA_QUERY_EN_RE = /\b(?:what(?:'s|\s+is|\s+are)?\s+(?:planned|scheduled|on\s+(?:my\s+)?(?:agenda|schedule|plate))|what\s+do\s+i\s+have(?:\s+(?:planned|scheduled|going\s+on|coming\s+up|on))?|what\s+(?:meetings?|events?|plans?|appointments?)\s+do\s+i\s+have|do\s+i\s+have\s+(?:any(?:thing)?|a\s+meeting|meetings?|events?|plans?|appointments?)|any\s+(?:meetings?|events?|plans?|appointments?)|am\s+i\s+(?:free|busy|available|booked)|are\s+(?:we|there)\s+any\s+meetings?|how\s+busy\s+am\s+i|is\s+my\s+(?:day|week|morning|afternoon|evening|schedule)\s+(?:free|busy|open|full|clear))\b/i;

const AGENDA_LEAD_IN_EN_RE = new RegExp(
  `[\\s,]|${AGENDA_TIME_EN_RE.source}|\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?\\b|\\b(?:hi|hey|hello|neo|ok|okay|yes|thanks|thank\\s+you|so|and|also|then|well|actually|again|now|please|can\\s+you|could\\s+you|tell\\s+me|let\\s+me\\s+know|check|see|if|whether|on|for|in|at|during|from|to|between)\\b`,
  'gi',
);

const CALENDAR_WRITE_INTENT_RE = /(?:新建|创建|添加|加一个|加个|建一个|建个|约一个|约个|安排一个|排一个|删除|删掉|移除|取消|修改|更改|调整|改到|改成|推迟|提前)[^，。,.;；\n]{0,12}(?:日程|日历|会议|活动)|(?:日程|日历|会议|活动)[^，。,.;；\n]{0,8}(?:改到|改成|修改|更改|调整|删除|删掉|取消|推迟|提前)|\b(?:create|add|schedule|book|set\s+up|update|edit|change|move|reschedule|delete|remove|cancel)\s+(?:a|an|the|my|this|that)?\s*(?:calendar\s+)?(?:meeting|event|appointment|invite)\b/i;
// An agenda clause can also be the lead-in to a write whose object is implicit.
// Do not intercept these requests: existing explicit intent/follow-up carry owns them.
const CALENDAR_WRITE_FOLLOWUP_RE = /(?:新建|创建|添加|建|加|约|排)(?:一)?个|(?:都|全部|统统)(?:取消|删除|删掉)|(?:改到|改成|移到|推迟到|提前到)|\b(?:create|add|schedule|book|set\s+up|update|edit|change|move|reschedule|delete|remove|cancel)\s+(?:it|them|these|those|all)\b/i;
const CALENDAR_TOOL_NAME_SET = new Set(CONNECTOR_TOOL_NAMES.calendar ?? ['calendar']);
const AGENDA_EN_TIME_SUFFIX_RE = new RegExp(`^(?:(?:on|for|during)\\s+)?${AGENDA_TIME_EN_RE.source}(?:\\s+(?:morning|afternoon|evening))?$`, 'i');

function standaloneCalendarRequest(text: string): string {
  const request = text.trim().replace(/[.!?。！？]+$/u, '').trimEnd();
  // A question inside a compound request is not a read-only turn. Leave the
  // full request to existing intent/carry instead of enumerating write verbs.
  return /[.!?。！？;；\n]/u.test(request) ? '' : request;
}

/**
 * 'standalone': the whole turn is an agenda question, so a read is all it needs.
 * 'compound': an agenda question closes a turn that says something else first.
 */
function calendarAgendaQuestion(text: string): 'standalone' | 'compound' | null {
  const question = standaloneCalendarRequest(text);
  if (!question || OTHER_TARGET_RE.test(question) || isScheduleTaskChatIntent(question) || hasCalendarWriteIntent(question)) return null;

  if (AGENDA_NOUN_PHRASE_ZH_RE.test(question)) return 'standalone';
  const zh = AGENDA_QUERY_ZH_RE.exec(question);
  if (zh && !AGENDA_ARRANGE_ACTION_ZH_RE.test(question) && AGENDA_TIME_ZH_RE.test(question)) {
    if (!AGENDA_QUERY_PARTICLE_ZH_RE.test(question.slice(zh.index + zh[0].length))) return null;
    return question.slice(0, zh.index).replace(AGENDA_LEAD_IN_ZH_RE, '') ? 'compound' : 'standalone';
  }
  const en = AGENDA_QUERY_EN_RE.exec(question);
  if (!en || !AGENDA_TIME_EN_RE.test(question)) return null;
  const rest = question.slice(en.index + en[0].length).trim();
  if (rest && !AGENDA_EN_TIME_SUFFIX_RE.test(rest)) return null;
  return question.slice(0, en.index).replace(AGENDA_LEAD_IN_EN_RE, '') ? 'compound' : 'standalone';
}

function isConnectorFollowup(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= FOLLOWUP_MAX_CHARS
    && !OTHER_TARGET_RE.test(trimmed) && !isScheduleTaskChatIntent(trimmed)
    && (READ_CONTINUATION.test(trimmed) || FOLLOWUP_CUE_RE.test(trimmed) || FOLLOWUP_TIME_RE.test(trimmed));
}

function explicitConnectorIntent(userText: string): string[] {
  return explicitNativeConnectorIntent(userText, isScheduleTaskChatIntent(userText));
}

function hasCalendarWriteIntent(userText: string): boolean {
  return CALENDAR_WRITE_INTENT_RE.test(userText) || CALENDAR_WRITE_FOLLOWUP_RE.test(userText);
}

function hasExplicitCalendarReadIntent(userText: string): boolean {
  const request = standaloneCalendarRequest(userText);
  return !!request && explicitConnectorIntent(request).includes('calendar') && !hasCalendarWriteIntent(request);
}

function hasPriorCalendarUse(priorMessages: NativeConnectorIntentInput['priorMessages']): boolean {
  if (!priorMessages?.length) return false;
  for (const message of priorMessages) {
    if (message.isMeta || message.visibility === 'rewound') continue;
    if (message.role === 'assistant') {
      if (message.toolCalls?.some((call) => CALENDAR_TOOL_NAME_SET.has(call.name))) {
        return true;
      }
      continue;
    }
    if (message.role === 'user' && (!message.source || message.source === 'user')) {
      const content = extractUserRequest(message.content);
      if (explicitConnectorIntent(content).includes('calendar')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True when this chat already used the calendar and the current turn asks an agenda
 * question or explicitly asks to read the calendar (so the model must re-read live).
 */
export function shouldRequireFreshCalendarRead(
  userText: string,
  priorMessages?: NativeConnectorIntentInput['priorMessages'],
): boolean {
  if (!hasPriorCalendarUse(priorMessages)) return false;
  return hasExplicitCalendarReadIntent(userText)
    || connectorIntent({ userText, priorMessages }).readOnlyConnectorIds.has('calendar');
}

interface ConnectorIntentMatch {
  connectorIds: string[];
  readOnlyConnectorIds: ReadonlySet<string>;
}

function connectorIntent(input: NativeConnectorIntentInput): ConnectorIntentMatch {
  const current = explicitConnectorIntent(input.userText);
  if (current.includes('calendar')) return { connectorIds: current, readOnlyConnectorIds: new Set() };
  const agenda = hasPriorCalendarUse(input.priorMessages) ? calendarAgendaQuestion(input.userText) : null;
  if (agenda === 'standalone' && !current.length) {
    return { connectorIds: ['calendar'], readOnlyConnectorIds: new Set(['calendar']) };
  }
  // A compound turn may also ask for a change: explicit intent and existing carry decide
  // first, and the agenda question can only add the read tool, never take a tool away.
  const others = current.length ? current : carriedConnectorIntent(input);
  if (!agenda || others.includes('calendar')) return { connectorIds: others, readOnlyConnectorIds: new Set() };
  return { connectorIds: [...others, 'calendar'], readOnlyConnectorIds: new Set(['calendar']) };
}

function carriedConnectorIntent(input: NativeConnectorIntentInput): string[] {
  if (!isConnectorFollowup(input.userText)) return [];
  const history = input.priorMessages ?? [];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (message.role !== 'user' || message.isMeta || message.visibility === 'rewound'
      || (message.source && message.source !== 'user')) continue;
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
 * unchecked（重启后未探测）仍算可用。未启用、未注册，或 Reminders/Mail 授权被拒
 * （以及 Mail 上次探测超时）时，只放读工具，让调用方刷新状态或拿到对应连接器指引。
 */
export function getNativeConnectorToolNamesForIntent(input: NativeConnectorIntentInput): string[] {
  // Deferred preload sees model-facing blocks such as <calendar_fresh_read>.
  // Match the same user request as the foreground allowlist, including read continuations.
  const userText = extractUserRequest(input.userText);
  const { connectorIds: matched, readOnlyConnectorIds } = connectorIntent({ ...input, userText });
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
    if (
      readiness === 'failed' && (
        ((connectorId === 'mail' || connectorId === 'reminders')
          && (status?.errorCode === 'not_authorized' || status?.detailCode === 'awaiting_permission'))
        || (connectorId === 'mail' && status?.detailCode === 'timeout')
      )
    ) {
      exposeReadToolOnly(connectorId);
      continue;
    }
    if (readiness === 'failed' || readiness === 'unavailable') {
      logger.warn(`[ContextAssembly] Enabled native connector not preloaded (reason: readiness-${readiness}): ${connectorId}`);
      continue;
    }
    if (readOnlyConnectorIds.has(connectorId) || READ_CONTINUATION.test(userText.trim())) {
      exposeReadToolOnly(connectorId);
      continue;
    }
    for (const toolName of CONNECTOR_TOOL_NAMES[connectorId] ?? []) {
      if (!isCoreToolName(toolName)) tools.push(toolName);
    }
  }
  return tools;
}
