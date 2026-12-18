// ============================================================================
// Prompt Suggestions Service - 智能提示建议
// ============================================================================

import { createLogger } from '../infra/logger';
import {
  stripTelemetryRecoveryNotice,
  stripTelemetryRecoveryNoticeOrResidue,
} from '../../../shared/telemetryRecovery';
import { LANGUAGE_NAME, type SessionTitleLanguage } from '../../../shared/sessionTitlePrompt';
import { HostReasonCode } from '../../../shared/contract/permission';
import { isRelayedInputMessage } from '../../../shared/contract/message';
import { isSessionTaskUserDeniedDetail } from '../../../shared/constants/sessionCommandCenter';
import { USER_DENIED_SUGGESTION_IDS, USER_DENIED_SUGGESTION_SOURCE } from '../../../shared/constants/followUpSuggestions';
import { readUiLanguage } from '../../session/sessionTitleHostPrompt';

const logger = createLogger('PromptSuggestions');

// 同一份提示词正文；只换输出语言句、对话角色标签和长度上限。zh 正文与改前逐字相同。
const TRANSCRIPT_LABEL: Record<SessionTitleLanguage, { user: string; assistant: string }> = {
  zh: { user: '用户', assistant: '助手' },
  en: { user: 'User', assistant: 'Assistant' },
};
const SUGGESTION_LENGTH_RULE: Record<SessionTitleLanguage, string> = {
  zh: '15 字以内',
  en: 'at most 8 words',
};
// 与会话标题的 CJK_CHAR 同一字符类，但不用 /g，避免 test() 的 lastIndex 串行漏判。
const CJK_SCRIPT = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;

function matchesUiScript(line: string, language: SessionTitleLanguage): boolean {
  const hasCjk = CJK_SCRIPT.test(line);
  return language === 'en' ? !hasCjk : hasCjk;
}

const CONTEXT_MESSAGE_LIMIT = 10;
const USER_MESSAGE_MAX_CHARS = 600;
const ASSISTANT_MESSAGE_MAX_CHARS = 300;

// 禁止词 + 紧跟的「用/使用/运行…」动词 + 被禁的 ASCII 名称（可用 / 、, 和 或 and or 连接）
// 如 "不要用 Bash/curl" → bash, curl；"don't use curl or wget" → curl, wget。
// 只认这种明确的「别用某工具」结构，"don't put it in the README"、"No, use Python"、「识别 Excel」不触发。
const BAN_NAME = '[A-Za-z][A-Za-z0-9_.-]{2,}';
// 列表续接处遇到动词/虚词即停（"curl, use wget" 停在 use；"curl and then retry" 停在 then），不再往后收词
const STOP_WORDS = 'use|using|then|just|instead|retry|try|run|please|but|so|because|it|this|that|the|a|an|also|again|and|or|with|for|any|them|those|you';
const BAN_TERM_PATTERN = new RegExp(
  '(?:(?:不要|不用|禁止|不许|不能|不准|别)(?:再用|再|使用|调用|执行|运行|用|跑|去)|' +
    "\\b(?:don['’]t|do not|never|must not)\\s+(?:use|using|run|call|rely on)\\b)\\s*" +
    `(${BAN_NAME}(?:\\s*(?:[/、,，&]|和|或|(?:and|or)\\b)\\s*(?!(?:${STOP_WORDS})\\b)${BAN_NAME})*)`,
  'gi',
);
const NON_TOOL_WORDS = new Set([...STOP_WORDS.split('|'), 'tool', 'tools', 'command', 'commands', 'line', 'anything']);

function extractBannedTerms(messages: Array<{ role: string; content?: string }>): string[] {
  const terms = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'user' || !m.content) continue;
    for (const match of m.content.matchAll(BAN_TERM_PATTERN)) {
      for (const word of match[1].match(new RegExp(BAN_NAME, 'g')) ?? []) {
        const lower = word.toLowerCase().replace(/[.-]+$/, '');
        if (lower.length >= 3 && !NON_TOOL_WORDS.has(lower)) terms.add(lower);
      }
    }
  }
  return [...terms];
}

function mentionsTerm(text: string, term: string): boolean {
  return text.toLowerCase().split(/[^a-z0-9_.-]+/).some(w => w.replace(/^[.-]+|[.-]+$/g, '') === term);
}

export interface PromptSuggestion {
  id: string;
  text: string;
  source: 'context' | 'git' | 'history' | 'files' | 'user_denied';
  category?: 'plan_step' | 'desktop_task' | 'workspace_signal';
  timestampMs?: number;
  priority?: 'high' | 'medium' | 'low';
}

/** finalizer 传的是本 run 的完整 Message[]；这里只声明判终态要读的字段。 */
interface SuggestionSourceMessage {
  role: string;
  content?: string;
  metadata?: object | null;
  toolResults?: ReadonlyArray<{ success: boolean; metadata?: Record<string, unknown> }>;
}

type RunTerminalKind = 'user_denied' | 'default';

/**
 * 记日志用：哪个 run 收的尾。后台任务的 run 和前台主 run 共用会话 id，而且后台 run 跑在主 run
 * 那次 delegate_task 调用的追踪上下文里（环境里的 runId 是主 run 的），只有 finalizer 自己的 runId / auxiliaryRun 分得开。
 */
interface SuggestionRunIdentity {
  sessionId: string;
  runId?: string;
  auxiliaryRun: boolean;
}

/**
 * 每个会话里还在等快模型的建议调用。同一会话有 run 以用户拒绝收尾时，把它们全标成过时：
 * 它们算的是拒绝之前的对话，晚几秒回来会盖掉拒绝后的三条（F06 实测：主 run 的「把文件发给我」
 * 比后台 run 的拒绝建议晚到 2 秒）。调用结束即移除，不留常驻状态（quickTask 走 fetch，挂住的请求
 * 也会被 undici 的默认超时结束）。
 */
const inFlightQuickCalls = new Map<string, Set<{ stale: boolean }>>();

/** 登记一次在途的快模型调用；end 在调用结束（含抛错）时把它移除。没有会话身份的调用不登记。 */
function beginQuickCall(sessionId: string | undefined): { stale: boolean; end: () => void } {
  const call = { stale: false, end: () => {} };
  if (!sessionId) return call;
  const calls = inFlightQuickCalls.get(sessionId) ?? new Set<{ stale: boolean }>();
  inFlightQuickCalls.set(sessionId, calls.add(call));
  call.end = () => {
    calls.delete(call);
    if (calls.size === 0) inFlightQuickCalls.delete(sessionId);
  };
  return call;
}

type ResultLike = { success: boolean; metadata?: Record<string, unknown> };
type SessionTaskRow = { shortName?: unknown; status?: unknown; detail?: unknown } | null;

/** delegate_task / task_status 的回执（metadata.sessionTask）；delegate_task 的 outcome 是 accepted / queued / reused。 */
function sessionTaskReceipt(result: ResultLike): { delegated: boolean; tasks: SessionTaskRow[] } | undefined {
  const receipt = result.metadata?.sessionTask as { outcome?: unknown; tasks?: unknown } | undefined;
  if (!receipt || !Array.isArray(receipt.tasks)) return undefined;
  return { delegated: receipt.outcome !== 'status', tasks: receipt.tasks as SessionTaskRow[] };
}

/**
 * 本 run 自己派出去的后台任务，在回执里显示为「用户拒绝 → 已停」。task_status 列的是整个会话的任务
 * （按创建先后，更早轮次被拒的也在里面），所以只认本 run 用 delegate_task 派出的短名，同名取最后一行。
 */
function reportsOwnTaskDenied(result: ResultLike, ownTasks: ReadonlySet<string>): boolean {
  const receipt = sessionTaskReceipt(result);
  if (!receipt) return false;
  const latest = new Map<string, SessionTaskRow>();
  for (const task of receipt.tasks) if (typeof task?.shortName === 'string') latest.set(task.shortName, task);
  return [...ownTasks].some((name) => {
    const task = latest.get(name);
    return task?.status === 'cancelled' && typeof task.detail === 'string' && isSessionTaskUserDeniedDetail(task.detail);
  });
}

function isUserDeniedResult(result: ResultLike, ownTasks: ReadonlySet<string>): boolean {
  if (result.success) return reportsOwnTaskDenied(result, ownTasks);
  const code = (result.metadata?.hostReason as { code?: unknown } | undefined)?.code;
  return code === HostReasonCode.PermissionDeniedByUser || code === HostReasonCode.PermissionSkippedAfterUserDenial;
}

/**
 * 本 run 怎么收的尾：只看最后一条 user 消息之后（本 run 自己的消息），更早轮次的拒绝不算。
 * 最后一批工具结果里有用户拒绝（同批并发的调用算一起），或本 run 派出的后台任务回报「用户拒绝 → 已停」→ user_denied；
 * 之后又有任何别的工具结果（成功或别的失败）就不再算。
 */
function classifyRunTerminal(messages: readonly SuggestionSourceMessage[]): RunTerminalKind {
  let start = messages.length;
  while (start > 0 && messages[start - 1].role !== 'user') start--;
  const ownTasks = new Set<string>();
  let denied = false;
  for (const message of messages.slice(start)) {
    const results = message.toolResults ?? [];
    if (!results.length) continue;
    for (const result of results) {
      const receipt = sessionTaskReceipt(result);
      if (!receipt?.delegated) continue;
      for (const task of receipt.tasks) if (typeof task?.shortName === 'string') ownTasks.add(task.shortName);
    }
    denied = results.some((result) => isUserDeniedResult(result, ownTasks));
  }
  return denied ? 'user_denied' : 'default';
}

/**
 * Generate context-aware follow-up suggestions using LLM
 * Called after each assistant turn completes
 */
export async function generateContextSuggestions(
  messages: readonly SuggestionSourceMessage[],
  run?: SuggestionRunIdentity,
): Promise<PromptSuggestion[]> {
  try {
    const terminalKind = classifyRunTerminal(messages);
    logger.info('Follow-up suggestions: run terminal kind', {
      terminalKind,
      sessionId: run?.sessionId,
      runId: run?.runId,
      auxiliaryRun: run?.auxiliaryRun,
    });
    if (terminalKind === 'user_denied') {
      for (const call of (run && inFlightQuickCalls.get(run.sessionId)) || []) call.stale = true;
      // 用户自己在确认卡上拒绝的，不是故障：不让快模型去猜「检查网络 / 重新执行」，直接给三条固定的下一步。
      return Object.values(USER_DENIED_SUGGESTION_IDS).map((id) => ({ id, text: '', source: USER_DENIED_SUGGESTION_SOURCE }));
    }

    const language = readUiLanguage();
    const labels = TRANSCRIPT_LABEL[language];
    // Extract recent conversation context
    const windowed = messages
      // 宿主转交的任务说明/回写通知不当「用户」那一侧的话（建议与禁用词都只看用户原话）
      .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content && !isRelayedInputMessage(m))
      .slice(-CONTEXT_MESSAGE_LIMIT);
    const recentMessages = windowed
      .map(m => {
        const limit = m.role === 'user' ? USER_MESSAGE_MAX_CHARS : ASSISTANT_MESSAGE_MAX_CHARS;
        const label = m.role === 'user' ? labels.user : labels.assistant;
        const cleaned = m.role === 'user'
          ? stripTelemetryRecoveryNoticeOrResidue(m.content || '')
          : stripTelemetryRecoveryNotice(m.content || '');
        return `${label}: ${cleaned.slice(0, limit)}`;
      })
      .join('\n');

    if (!recentMessages) return [];

    const { quickTask } = await import('../../model/quickModel');

    const prompt = `Write every suggestion in ${LANGUAGE_NAME[language]}.
根据以下对话，生成 2-3 个用户可能的后续提问或指令。要求：
- 每行一个建议，不要编号
- 简短（${SUGGESTION_LENGTH_RULE[language]}），以动词开头
- 基于对话上下文，是合理的下一步操作
- 不要重复已经完成的事情
- 尊重用户在对话中提出的任何拒绝、禁止、限制或偏好，后说的优先；绝不建议被拒绝的操作，也不建议它的同义做法
- 面向不懂技术的普通人，用日常用语；不要出现命令行、终端、端口、进程、shell、ping、工具、后台任务、代理等技术字眼，除非用户自己用过这些词；多用「把内容发给我」「换个办法」这类大白话

对话：
${recentMessages}

后续建议：`;
    logger.debug('Context suggestion prompt language', {
      language,
      rule: `Write every suggestion in ${LANGUAGE_NAME[language]}.`,
    });

    const call = beginQuickCall(run?.sessionId);
    const result = await quickTask(prompt, undefined, undefined, { lane: 'background' }).finally(call.end);
    if (call.stale) {
      logger.info('Follow-up suggestions dropped: a later run in this session ended on a user deny', {
        sessionId: run?.sessionId,
        runId: run?.runId,
      });
      return [];
    }
    if (!result.success || !result.content) return [];

    const lines = result.content
      .split('\n')
      .map(l => l.replace(/^[-•\d.]\s*/, '').trim())
      .filter(l => l.length > 2 && l.length < 50);

    const scriptMatched = lines.filter(l => matchesUiScript(l, language));
    if (scriptMatched.length < lines.length) {
      logger.debug('Dropped suggestions whose script mismatches the UI language', {
        reason: language === 'en' ? 'contains-cjk' : 'no-cjk',
        dropped: lines.length - scriptMatched.length,
      });
    }

    const banned = extractBannedTerms(windowed);
    const allowed = banned.length
      ? scriptMatched.filter(l => !banned.some(t => mentionsTerm(l, t)))
      : scriptMatched;
    if (allowed.length < scriptMatched.length) {
      logger.debug('Dropped suggestions containing user-banned terms', { dropped: scriptMatched.length - allowed.length });
    }

    const suggestions = allowed.slice(0, 3).map((text, i) => ({
      id: `ctx-${i}`,
      text,
      source: 'context' as const,
    }));
    logger.debug('Context suggestions ready', {
      language,
      count: suggestions.length,
      texts: suggestions.map(s => s.text),
    });
    return suggestions;
  } catch (error) {
    logger.debug('Failed to generate context suggestions', { error });
    return [];
  }
}
