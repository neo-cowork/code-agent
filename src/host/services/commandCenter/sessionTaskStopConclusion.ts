// ============================================================================
// 后台会话任务（delegate_task）没做完就停下时，对话里要留一句白话结论
// （N-FIX-BROWSER-TASK-CONTEXT-BLOAT-SILENT-END）。
// 真正会开浏览器的后台任务走完整 AgentLoop，终态只有 task_completed / task_error 两种事件：
//   - 撞步数上限：主循环最后一轮由模型自己写收尾（措辞不固定），终态仍写「completed」；
//   - 最后一轮只有工具调用没有文字：conclusion 为空，旧文案写「任务已完成。」——撒谎；
//   - 结论只剩工具调用标记（剥掉后没有正文）：同样没有可用结果，不能因为标记非空就算完成；
//   - 中途报错：detail 是原始（常为英文）异常文本。
// 这里只做确定性改写，不多调一次模型；主循环 maxStepsFallback 不动。
// ============================================================================

import { AgentFailureCode, inferAgentFailureCode } from '../../../shared/contract/agentFailure';
import type { MessageMetadata } from '../../../shared/contract';
import { stripCardToolCallMarkup } from '../../../shared/modelMarkupStrip';
import { formatBackgroundTaskStop, formatLastPage, type SentActions } from '../../../shared/i18n/backgroundTaskStop';
import { describeSubagentStopReason } from '../../agent/subagentFailureReason';
import { formatSessionTaskCancelledClosing, formatSessionTaskDeliveryFailure, isSessionTaskCommandFailedDetail } from '../../../shared/constants/sessionCommandCenter';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../shared/i18n/sessionTaskClosingCopy';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import { getHostConnectorCopy } from '../../../shared/i18n/hostConnectorCopy';

function isUnconfirmedReminderCreateDetail(detail: string): boolean {
  for (const locale of ['zh', 'en'] as const) {
    const copy = getHostConnectorCopy(locale).reminders;
    if (detail === copy.unconfirmed || detail === copy.uncertainCreated) return true;
    const partialLead = copy.partialCreated('', '', []).split(locale === 'zh' ? '：' : ':')[0];
    if (partialLead && detail.startsWith(`${partialLead}${locale === 'zh' ? '：' : ':'}`)) return true;
  }
  return false;
}

type StoppedTaskStatus = 'completed' | 'failed' | 'cancelled';

interface StoppedTaskOutcome {
  status: StoppedTaskStatus;
  detail: string;
  /** 没做完就停下时给用户看的那一句（确定性、不依赖模型转述）；正常结束为 undefined。 */
  notice?: string;
  kind?: Exclude<NonNullable<MessageMetadata['backgroundTaskStopped']>['kind'], 'cancelled'>;
}

const CANCELLED_MARKER_RE = /^\[(?:cancelled|approval-withdrawn)\]$/i;
const INTERRUPTED_RESIDUE_RE = /\[(?:连接中断[^\]]*|未完成\s*[—-][^\]]*|已被新消息打断)\]\s*$/;

function stripUnverifiedLead(text: string): string {
  for (const lead of Object.values(SESSION_TASK_UNVERIFIED_REPORT_LEAD)) {
    if (text.startsWith(lead)) return text.slice(lead.length).trim();
  }
  return text;
}

/** 结论开头就承认没做成的措辞（封闭列表）。只认第一行行首，正文后面再出现不算。 */
const UNFINISHED_OPENERS = [
  '任务未完成', '任务未能完成', '任务没能完成', '任务无法完成', '任务没有完成', '任务失败', '任务执行失败', '未能完成', '没能完成', '没有完成', '无法完成', '执行失败',
  '抓取失败', '获取失败', '访问失败', '读取失败', '打开失败', '没有抓到', '没抓到',
  '无法打开', '无法访问该页面', '无法访问该网页', '无法访问该网址', '无法访问页面', '页面打不开', '打不开', '没能取到', '未能获取', '无法获取', '未能取到',
] as const;
const UNFINISHED_OPENERS_EN = /^(?:unable to|could not|couldn't|failed to|cannot|can't)\b/i;
const UNFINISHED_NOTICE = '这个后台任务没有完成你交代的事，下面是它留下的说明：';

/** 去掉 markdown 强调/行内代码/标题/项目符号标记，只留白话文字（红色失败块和结果行都是纯文本渲染）。 */
function toPlainText(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/, '').replace(/(\*\*|__|`)/g, ''))
    .join('\n');
}

/**
 * 第二条规则：首句里有「做了某事，但结果是失败」的否定结果从句（不要求开头是封闭列表里的词）。
 * 防误判：只看首句（正文后面、别的行里提到失败不算）；首句带「之前/上次/此前/已修复/已解决/已恢复」
 * 这类历史或修复限定词时，说的是过去的失败，不是这次的结果，放行。
 */
const NEGATIVE_RESULT_CLAUSE = /失败了|没有成功|没成功|没能成功|未成功|未能成功|没有拿到任何|没拿到任何/;
const HISTORICAL_QUALIFIER = /之前|上次|此前/;
const RECOVERY = /已修复|已解决|已恢复/;

function conclusionHead(conclusion: string): string {
  const first = conclusion.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  return first
    .replace(/^(?:[>#*_`\-+\s]|\d+[.)、]\s*)+/, '')
    .replace(/^(?:结论|结果|总结|说明)\s*[:：]\s*/, '')
    .replace(/^[*_`\s]+/, '');
}

const resultWords = new Intl.Segmenter('zh', { granularity: 'word' });

function opensWithUnfinished(conclusion: string): boolean {
  const head = conclusionHead(conclusion);
  const sentence = head.split(/[。！？!?]/)[0] ?? '';
  const clauses = sentence.split(/[，,；;]/).map((part) => part.trim());
  // Parse a subject + result followed by an optional explanation.
  // A relative clause or a metric describes something else. Keep those
  // separate from a failure report, even when they share the same prefix.
  const opening = clauses[0].replaceAll('*', '');
  // Qualifiers in the target or explanation cannot modify the result.
  // Task-level outcomes take precedence over subordinate progress.
  const declared = UNFINISHED_OPENERS.some((opener) => {
    if (!opening.startsWith(opener)) return false;
    if (!opener.endsWith('失败')) return true;
    const suffix = opening.slice(opener.length);
    if (!suffix || ':：—（( '.includes(suffix[0])) return true;
    const words = Array.from(resultWords.segment(suffix), (p) => p.segment);
    if (words[0] === '是' || words[0] === '的') words.shift();
    return ['原因', '因为', '由于'].includes(words[0])
      && !RECOVERY.test(suffix.split(/[:：]/, 1)[0]);
  });
  // When the task explicitly declares failure, fixing a subproblem does
  // not supply a new task outcome. Recovery only scopes narrative attempts.
  if (declared || UNFINISHED_OPENERS_EN.test(head)) return true;
  return clauses.reduce((failed, part) => {
    if (RECOVERY.test(part)) return false;
    return failed || (!HISTORICAL_QUALIFIER.test(part) && NEGATIVE_RESULT_CLAUSE.test(part));
  }, false);
}

/** 无需改写（已完成且有正常结论 / 已是白话失败说明）时原样返回。 */
export function resolveStoppedTaskOutcome(input: {
  status: StoppedTaskStatus;
  detail: string | undefined;
  lastUrl?: string;
  /** 主循环撞步数上限（结构化信号：error 事件 code=MAX_ITERATIONS_REACHED）；max 为该任务实际生效的上限。 */
  stepCap?: { max: number };
  /** detail 已是宿主按结构化结局写好的折叠句（见 backgroundRunOutcome）：原样当失败说明，不再按措辞改写。 */
  hostWritten?: boolean;
  requestedFileDelivered?: boolean;
  /** An additional negative signal only. It cannot supply a missing receipt. */
  reportedUnfinished?: boolean;
  /** 停下前已经送出的点击、按键、输入：说明里先请用户核对目标窗口，再谈继续。 */
  sentActions?: SentActions;
}): StoppedTaskOutcome {
  const { sentActions } = input;
  const raw = input.detail?.trim() ?? '';
  if (input.status === 'completed') {
    // 可用结论看剥掉工具调用标记之后的正文。只剩标记时与空结论同一句。
    const detail = stripCardToolCallMarkup(raw);
    if (input.stepCap) {
      const max = input.stepCap.max;
      const head = formatBackgroundTaskStop({
        lastPage: input.lastUrl,
        stepCap: { iterations: max, maxIterations: max },
        sentActions,
      });
      return { status: 'failed', detail: detail ? `${head}\n\n它停下前留下的说明：${detail}` : head, notice: head, kind: 'step_cap' };
    }
    if (!detail && input.requestedFileDelivered) return { status: 'completed', detail };
    if (!detail) {
      const notice = formatBackgroundTaskStop({ lastPage: input.lastUrl, sentActions });
      return { status: 'failed', detail: notice, notice, kind: 'no_conclusion' };
    }
    const unwrapped = stripUnverifiedLead(detail);
    if (CANCELLED_MARKER_RE.test(unwrapped)) {
      return { status: 'cancelled', detail: formatSessionTaskCancelledClosing(resolveSessionTaskResultLocale()) };
    }
    if (INTERRUPTED_RESIDUE_RE.test(unwrapped)) {
      const plain = toPlainText(unwrapped.replace(INTERRUPTED_RESIDUE_RE, '').trim());
      const head = formatBackgroundTaskStop({ lastPage: input.lastUrl, sentActions });
      return {
        status: 'failed',
        detail: plain ? `${head}\n\n${plain}` : head,
        notice: head,
        kind: 'error',
      };
    }
    if (!input.requestedFileDelivered && (input.reportedUnfinished || opensWithUnfinished(detail))) {
      // notice → task.stopped.content → 对话里的红色失败块（只放首行）；detail → [任务结果] 行 / 查看详情（全文）。
      const plain = toPlainText(detail);
      const firstLine = plain.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
      return { status: 'failed', detail: `${UNFINISHED_NOTICE}\n\n${plain}`, notice: `${UNFINISHED_NOTICE}${firstLine}`, kind: 'error' };
    }
    return { status: 'completed', detail };
  }
  const detail = raw;
  const isTerminalDeliveryFailure = (['approval_timeout', 'repair_exhausted', 'mail_send_blocked'] as const).some((reason) => (
    (['zh', 'en'] as const).some((locale) => formatSessionTaskDeliveryFailure(reason, locale, detail) === detail)
  ));
  if (input.hostWritten || isTerminalDeliveryFailure || isSessionTaskCommandFailedDetail(detail) || isUnconfirmedReminderCreateDetail(detail)) return { status: 'failed', detail, notice: detail, kind: 'error' };
  const code = inferAgentFailureCode({ error: detail, defaultCode: AgentFailureCode.Unknown });
  const reason = describeSubagentStopReason(detail || '执行失败', code, sentActions);
  const failedDetail = input.lastUrl ? `${reason}${formatLastPage(input.lastUrl, sentActions?.locale)}` : reason;
  return { status: 'failed', detail: failedDetail, notice: failedDetail, kind: 'error' };
}
