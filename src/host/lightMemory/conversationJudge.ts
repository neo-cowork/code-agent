// ============================================================================
// Conversation Judge — Session-end LLM judgment for Light Memory
// Replaces the old "slice first 50 chars as title" heuristic with a memory-model
// judgment: is this conversation worth keeping, is it a meeting, a real title,
// and the durable knowledge worth remembering.
//
// Runs on the configurable memory model (default: routing.fast) and degrades
// gracefully to the previous truncation heuristic when the model is unavailable or fails, so a model
// outage never drops summaries.
// ============================================================================

import { truncateForOutbound } from '../security/outboundSecretMask';
import * as path from 'path';
import { memoryTask } from '../model/quickModel';
import { runWithQuickModelSignal } from '../model/memoryModelOverrideScope';
import { withTimeout } from '../services/infra/timeoutController';
import { createLogger } from '../services/infra/logger';
import { SESSION_JUDGE } from '../../shared/constants';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../shared/telemetryRecovery';
import { hasMatchingClosingBrace } from './jsonObjectBraces';
import { listMemoryFiles } from './lightMemoryIpc';
import { guardSensitiveText } from '../security/sensitiveDataGuard';

const logger = createLogger('ConversationJudge');

export interface DurableFact {
  /** 必须以 .md 结尾，且不能包含路径分隔符。 */
  filename: string;
  name: string;
  description: string;
  type: 'user' | 'feedback' | 'project' | 'people' | 'reference';
  content: string;
  /** 判断器给出的置信度 (0-1)。缺失/越界时解析侧回落保守缺省（不低于丢弃门）。 */
  confidence: number;
  /** 可选：这条事实修正/取代的现有记忆文件名（r5：写入侧只记录为新条目上的链接，不归档旧条目）。 */
  supersedes?: string;
}

export interface ConversationJudgment {
  /** 是否值得写入 recent-conversations。 */
  worth: boolean;
  /** 是否为会议、转录或纪要类内容。 */
  isMeeting: boolean;
  /** 简洁的会话主题。 */
  title: string;
  /** 1-3 条值得记住的用户意图或关键信息。 */
  worthKnowledge: string[];
  /** 跨会话仍然成立的稳定用户事实。 */
  durableFacts: DurableFact[];
  /** 判断来源，用于可观测性。 */
  source: 'llm' | 'heuristic';
}

const MAX_TITLE_CHARS = 50;
const MAX_HIGHLIGHT_CHARS = 60;
const MAX_HIGHLIGHTS = 3;

const JUDGE_PROMPT = `你是会话归档判断器。根据下面这段会话，判断它是否值得长期留存，并给出标题和要点。

只返回一个 JSON 对象，不要任何额外文字、不要 markdown 代码块：
{
  "worth": true 或 false,
  "isMeeting": true 或 false,
  "title": "不超过40字的简洁中文标题",
  "worthKnowledge": ["1-3 条值得记住的用户意图或关键信息，每条不超过60字"],
  "durableFacts": [
    {
      "filename": "稳定、可复用的英文短文件名.md",
      "name": "事实名称",
      "description": "一句话说明这条记忆是什么",
      "type": "user | feedback | project | people | reference 五选一",
      "content": "下次会话可直接使用的完整事实",
      "confidence": "0到1之间的小数，表示这条事实跨会话仍然成立的把握",
      "supersedes": "可选；若这条事实修正或取代了现有记忆文件清单中的某个文件，填那个文件名，否则省略该字段"
    }
  ]
}

判断规则：
- worth=false：闲聊、打招呼、"继续"/"好的"/"ok"/单字确认、无信息量的测试性输入。
- worth=true：有明确任务、决策、需求、知识点的会话。
- isMeeting=true：会议记录、录音转录、会议纪要、多人对话纪要类内容。
- title 抓住会话主题；worthKnowledge 抓住用户真正想达成什么、定了什么。
- durableFacts 只收用户在对话中顺带透露、下次仍然成立的稳定事实，例如所在城市、家庭构成、预算档位、口味或忌口、常用平台与账号、明确表达的工作偏好，或用户对你的纠正。
- 最强信号：你为了完成任务向用户问了一个问题，用户回答了，而且这个答案下次仍然成立。这种事实必须收进 durableFacts。
- 用户提到同事、客户、团队或组织是谁、做什么、负责什么，用 type=people 收（一人或一个组织一条）；某个项目的当前进展、里程碑、负责人用 type=project 收（一个项目一条）。同一段话里既有人又有项目进展时拆成两条分别收，不要合成一条。这两类里的相对日期（下周三、明天）必须按说这句话的那条用户消息标注的日期换成绝对日期（YYYY-MM-DD）再写入 content，不要按今天算。
- durableFacts 不收本次任务的临时状态、不收能从材料本身推导出的代码或文档或数据自带信息、不收闲聊和一次性调试细节。
- durableFacts 返回空数组是正常结果，宁缺勿滥；绝大多数轮次都应该返回 []。
- confidence 校准：用户亲口明说、且明确跨会话成立的给 0.5 以上；从措辞推断、可能只在本任务成立、或拿不准的给 0.5 以下——低于 0.5 的事实会被直接丢弃，不要为了写进而抬高。
- supersedes 只能从下面给出的现有记忆文件清单里选；清单为空或没有可取代的文件时必须省略，禁止编造文件名。
- directive 类记忆不会出现在清单里：它们由用户显式确认建立、只能由用户移除，supersedes 永远不许指向 directive，即使你猜到了文件名。`;

/**
 * Truncate a string to a max length with an ellipsis.
 */
function truncateForPrompt(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? truncateForOutbound(trimmed, max).trim() + '...' : trimmed;
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? trimmed.slice(0, max).trim() + '...' : trimmed;
}

const FILLER_PUNCTUATION_AND_SPACE = /[\s，。！？、,.!?~…'"]+/g;
const FILLER_WHOLE_MESSAGE =
  /^(?:继续(?:吧|做)?|接着(?:做)?|好(?:的|吧|滴)?|行|可以|嗯+|哦+|噢+|对(?:的)?|是(?:的)?|收到|谢谢|多谢|ok|okay|yes|yep|sure|goon|continue|keepgoing|next|thanks|thankyou)+$/;
const RECENT_HIGHLIGHT_CANDIDATES = 5;

function isFillerUserMessage(message: string): boolean {
  const normalized = message.trim().toLowerCase().replace(FILLER_PUNCTUATION_AND_SPACE, '');
  if (Array.from(normalized).length <= 1) return true;
  return FILLER_WHOLE_MESSAGE.test(normalized);
}

function firstNonEmptyLineCollapsed(message: string): string {
  for (const rawLine of message.split(/\r?\n/)) {
    const collapsed = rawLine.replace(/\s+/g, ' ').trim();
    if (collapsed.length > 0) return collapsed;
  }
  return '';
}

function stripTrailingEllipsis(text: string): string {
  return text.trim().replace(/\.\.\.$/, '').trim();
}

function highlightMatchesTitle(highlight: string, title: string): boolean {
  const highlightCore = stripTrailingEllipsis(highlight);
  const titleCore = stripTrailingEllipsis(title);
  if (!highlightCore || !titleCore) return false;
  return (
    highlightCore === titleCore
    || titleCore.startsWith(highlightCore)
    || highlightCore.startsWith(titleCore)
  );
}

function guardMemoryMessages(rawUserMessages: string[]): string[] {
  // 先脱敏再截断：卡号被截成半截就认不出来了，半截数字也会进 recent-conversations
  return rawUserMessages.map((msg) => guardSensitiveText(msg, { surface: 'memory', mode: 'local-persist' }));
}

function buildHeuristicHighlights(guardedUserMessages: string[], title: string): string[] {
  return guardedUserMessages
    .filter((msg) => !isFillerUserMessage(msg))
    .slice(-RECENT_HIGHLIGHT_CANDIDATES)
    .map((msg) => {
      const firstLine = firstNonEmptyLineCollapsed(msg);
      return firstLine.length > MAX_HIGHLIGHT_CHARS
        ? firstLine.slice(0, MAX_HIGHLIGHT_CHARS).trim() + '...'
        : firstLine;
    })
    .filter((v, i, a) => v.length > 0 && a.indexOf(v) === i)
    .reverse()
    .filter((highlight) => !highlightMatchesTitle(highlight, title))
    .slice(0, MAX_HIGHLIGHTS);
}

/**
 * Heuristic judgment — mirrors the previous extractAndSaveConversationSummary
 * behavior without repeating the title in highlights or promoting filler turns.
 */
function heuristicJudgment(rawUserMessages: string[]): ConversationJudgment {
  const userMessages = guardMemoryMessages(rawUserMessages);
  const substantiveMessages = userMessages.filter((msg) => !isFillerUserMessage(msg));
  const latestSubstantive = substantiveMessages[substantiveMessages.length - 1];
  const title = latestSubstantive
    ? truncate(firstNonEmptyLineCollapsed(latestSubstantive), MAX_TITLE_CHARS)
    : '';

  if (!title) {
    logger.info('Heuristic summary skipped: no substantive user message', {
      reason: 'heuristic_no_substantive_message',
      userMessageCount: rawUserMessages.length,
    });
    return {
      worth: false,
      isMeeting: false,
      title: '',
      worthKnowledge: [],
      durableFacts: [],
      source: 'heuristic',
    };
  }

  const worthKnowledge = buildHeuristicHighlights(userMessages, title);

  return { worth: true, isMeeting: false, title, worthKnowledge, durableFacts: [], source: 'heuristic' };
}

const DURABLE_FACT_TYPES = new Set<DurableFact['type']>([
  'user',
  'feedback',
  'project',
  'people',
  'reference',
]);

/**
 * 置信度缺省与夹取：缺失或越界（非有限数 / 超出 [0,1]）一律回落保守缺省——
 * 不低于丢弃门（漏给字段不等于低置信度，不静默丢弃），也不顶到 1。
 */
function normalizeDurableFactConfidence(value: unknown): number {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= 0
    && value <= 1
    ? value
    : SESSION_JUDGE.DURABLE_FACT_CONFIDENCE_MISSING_DEFAULT;
}

/**
 * supersedes 形状校验：与 filename 同规则（.md 结尾、无路径分量），
 * 且不得指向自身；不合法时丢弃该字段（事实本身照常写入）。
 */
function normalizeDurableFactSupersedes(value: unknown, filename: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const supersedes = value.trim();
  if (
    !supersedes.endsWith('.md')
    || path.basename(supersedes) !== supersedes
    || path.win32.basename(supersedes) !== supersedes
    || supersedes === filename
  ) {
    return undefined;
  }
  return supersedes;
}

function parseDurableFacts(value: unknown): DurableFact[] {
  if (!Array.isArray(value)) return [];

  return value
    .flatMap((candidate): DurableFact[] => {
      if (typeof candidate !== 'object' || candidate === null) return [];
      const fact = candidate as Record<string, unknown>;
      if (
        typeof fact.filename !== 'string'
        || typeof fact.name !== 'string'
        || typeof fact.description !== 'string'
        || typeof fact.type !== 'string'
        || typeof fact.content !== 'string'
      ) {
        return [];
      }

      const filename = fact.filename.trim();
      const name = fact.name.trim();
      const description = fact.description.trim();
      const content = fact.content.trim();
      if (
        !filename.endsWith('.md')
        || path.basename(filename) !== filename
        || path.win32.basename(filename) !== filename
        || !DURABLE_FACT_TYPES.has(fact.type as DurableFact['type'])
        || !name
        || !description
        || !content
      ) {
        return [];
      }

      return [{
        filename,
        name,
        description,
        type: fact.type as DurableFact['type'],
        content: content.slice(0, SESSION_JUDGE.MAX_DURABLE_FACT_CHARS).trim(),
        confidence: normalizeDurableFactConfidence(fact.confidence),
        supersedes: normalizeDurableFactSupersedes(fact.supersedes, filename),
      }];
    })
    .slice(0, SESSION_JUDGE.MAX_DURABLE_FACTS);
}

type JudgmentParseFailure = 'empty_response' | 'no_json' | 'truncated_json' | 'invalid_json' | 'missing_title';

function parseJudgment(raw: string): ConversationJudgment | JudgmentParseFailure {
  if (!raw.trim()) return 'empty_response';

  const firstBrace = raw.indexOf('{');
  if (firstBrace === -1) return 'no_json';

  const match = raw.match(/\{[\s\S]*\}/);
  if (!match || !hasMatchingClosingBrace(raw, firstBrace)) return 'truncated_json';

  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return 'invalid_json';
  }
  if (typeof parsed !== 'object' || parsed === null) return 'invalid_json';

  const obj = parsed as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? truncate(obj.title, MAX_TITLE_CHARS) : '';
  if (!title && obj.worth !== false) return 'missing_title';

  const worthKnowledge = Array.isArray(obj.worthKnowledge)
    ? obj.worthKnowledge
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => truncate(v, MAX_HIGHLIGHT_CHARS))
        .slice(0, MAX_HIGHLIGHTS)
    : [];
  const durableFacts = parseDurableFacts(obj.durableFacts);

  return {
    worth: obj.worth !== false, // default to keeping unless explicitly false
    isMeeting: obj.isMeeting === true,
    title,
    worthKnowledge,
    durableFacts,
    source: 'llm',
  };
}

/**
 * Build the conversation snippet fed to the judge.
 */
function formatJudgeDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}（${d.toLocaleDateString('zh-CN', { weekday: 'long' })}）`;
}

function buildConversationSnippet(userMessages: string[], lastAssistant?: string, timestamps: number[] = []): string {
  const recent = userMessages.slice(-SESSION_JUDGE.RECENT_USER_TURNS);
  const recentTimes = timestamps.slice(-recent.length);
  const offset = recent.length - recentTimes.length;
  // 每条消息带它自己的日期：昨天说的「明天提测」不能按今天换算
  const lines = [
    `会话日期：${formatJudgeDate(recentTimes[recentTimes.length - 1] ?? Date.now())}`,
    ...recent.map((msg, i) => `用户消息${i + 1}（${formatJudgeDate(recentTimes[i - offset] ?? Date.now())}）：${msg.trim()}`),
  ];
  if (lastAssistant?.trim()) {
    lines.push(`助手最后回复：${truncateForPrompt(lastAssistant, 300)}`);
  }
  return lines.join('\n');
}

/**
 * 现有记忆文件清单（active 且非 directive 的记忆文件）。
 * 拼进判断器输入，让 supersedes 能指向真实存在的文件而不是编造文件名。
 * ① directive 不进清单——其建立要过交互确认门、只能由用户移除；supersedes
 * 只是记录在新条目上的链接（本单不归档旧条目），但仍排除 directive，避免诱导
 * 未来消费该链接的工单去自动顶替用户确认过的约束。
 * ② 条数封顶，输入 token 不随记忆量无界增长（超出部分本次不可被 supersedes，
 * 保守无害）。来源为全目录扫描 + active 过滤：类型信息在文件 frontmatter 里
 * 而不在 INDEX 行里，且与 INDEX 收录同判据（status 缺省按 active）。
 */
async function listExistingMemoryFilenames(): Promise<string[]> {
  try {
    const files = await listMemoryFiles();
    const filenames: string[] = [];
    for (const file of files) {
      if (filenames.length >= SESSION_JUDGE.DURABLE_FACT_SUPERSEDES_LIST_MAX) break;
      if ((file.status ?? 'active') === 'active' && file.type !== 'directive') filenames.push(file.filename);
    }
    return filenames;
  } catch (error) {
    logger.warn('读取记忆文件清单失败，supersedes 将拿不到现有文件清单', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function buildSupersedesFileListPrompt(filenames: string[]): string {
  if (filenames.length === 0) {
    return '\n\n现有记忆文件清单：空（本次所有 supersedes 字段必须省略）。';
  }
  return `\n\n现有记忆文件清单（supersedes 只能从中选择）：\n${filenames.map((f) => `- ${f}`).join('\n')}`;
}

/**
 * Judge a conversation for Light Memory archival.
 *
 * Uses the configurable memory model with a hard timeout; falls back to the truncation
 * heuristic on any failure so summaries are never silently lost.
 */
export async function judgeConversation(input: {
  userMessages: string[];
  /** 与 userMessages 一一对应的消息时间戳（ms）；缺省按判官运行时刻。 */
  userMessageTimestamps?: Array<number | undefined>;
  lastAssistant?: string;
}): Promise<ConversationJudgment> {
  const kept = input.userMessages
    .map((m, i) => ({ text: m ? stripTelemetryRecoveryNoticeOrResidue(m) : m, at: input.userMessageTimestamps?.[i] }))
    .filter((m) => m.text && m.text.trim().length > 0);
  const userMessages = kept.map((m) => m.text);
  const timestamps = kept.every((m) => Number.isFinite(m.at)) ? kept.map((m) => m.at as number) : [];
  if (userMessages.length === 0) {
    return {
      worth: false,
      isMeeting: false,
      title: '',
      worthKnowledge: [],
      durableFacts: [],
      source: 'heuristic',
    };
  }

  const deadline = performance.now() + SESSION_JUDGE.TIMEOUT_MS;
  const timeoutMessage = 'Conversation judgment timed out';
  let attempt = 1;

  function checkDeadline(): void {
    if (performance.now() >= deadline) throw new Error(timeoutMessage);
  }

  const controller = new AbortController();
  try {
    // Include the memory file scan and both model attempts in one timeout budget.
    const judgment = await withTimeout(
      runWithQuickModelSignal(controller.signal, async () => {
        const existingFilenames = await listExistingMemoryFilenames();
        const prompt = `${JUDGE_PROMPT}${buildSupersedesFileListPrompt(existingFilenames)}\n\n会话内容：\n${buildConversationSnippet(userMessages, input.lastAssistant, timestamps)}`;
        const budgets = [SESSION_JUDGE.MAX_TOKENS, SESSION_JUDGE.RETRY_MAX_TOKENS];
        for (const [index, maxTokens] of budgets.entries()) {
          checkDeadline();
          attempt = index + 1;
          const result = await memoryTask(prompt, maxTokens);
          checkDeadline();

          if (!result.success && result.failureReason !== 'empty_response' && result.failureReason !== 'truncated_response') {
            logger.warn('Quick model unavailable for judgment, using heuristic', {
              reason: 'model_unavailable',
              attempt,
              error: result.error,
            });
            break;
          }

          const parsed = result.success
            ? parseJudgment(result.content ?? '')
            : result.failureReason === 'truncated_response' ? 'truncated_json' : 'empty_response';
          if (typeof parsed !== 'string') return parsed;

          const retry = index + 1 < budgets.length && (parsed === 'truncated_json' || parsed === 'empty_response');
          if (retry) {
            logger.warn('Conversation judgment incomplete, retrying', { reason: parsed, attempt });
          } else {
            logger.warn('Conversation judgment unparsable, using heuristic', { reason: parsed, attempt });
            break;
          }
        }
        return undefined;
      }),
      SESSION_JUDGE.TIMEOUT_MS,
      timeoutMessage,
    );

    if (judgment) {
      logger.info('Conversation judged via LLM', {
        worth: judgment.worth,
        isMeeting: judgment.isMeeting,
        title: judgment.title.slice(0, 30),
      });
      // Backfill highlights from substantive user messages under the LLM title.
      if (judgment.worth && judgment.worthKnowledge.length === 0) {
        judgment.worthKnowledge = buildHeuristicHighlights(guardMemoryMessages(userMessages), judgment.title);
      }
      return judgment;
    }
  } catch (error) {
    logger.warn('Conversation judgment failed, using heuristic', {
      reason: error instanceof Error && error.message === timeoutMessage ? 'timeout' : 'model_unavailable',
      attempt,
      error: String(error),
    });
  } finally {
    controller.abort();
  }

  return heuristicJudgment(userMessages);
}
