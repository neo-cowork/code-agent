import { CRON_AGENT_SNAPSHOT, EXTERNAL_WATCH } from './constants';
import { isCronPermissionDeniedMarker } from './cronPermissionDenied';
import { truncateSummaryAtBoundary } from './truncateSummary';
import type { CronJobExecution } from './contract/cron';
import type { SessionOriginKind } from './contract/session';

// Use the opening delimiter to select the closing tag while keeping the body in capture 1.
const CRON_SUMMARY_BLOCK_PATTERN = /(?:<cron_summary\s*>|\[cron_summary\s*\])((?:(?<=>)[\s\S]*?(?=<\/cron_summary\s*>)|(?<=\])[\s\S]*?(?=\[\/cron_summary\s*\])))(?:<\/cron_summary\s*>|\[\/cron_summary\s*\])/i;
const CRON_NOT_DONE_LINE = /^[^\S\r\n]*outcome[^\S\r\n]*:[^\S\r\n]*not_done[^\S\r\n]*$/i;

/** The tag pattern is shared by the parser and push-body sanitizer. */
export const CRON_SUMMARY_TAG_PATTERN = CRON_SUMMARY_BLOCK_PATTERN;

/**
 * 提取 <cron_alert> 内文（N-CRON-RESTATE-HUMAN-WHEN-FU1）：完成系统通知与推送清洗
 * 共用同一出口，先剥全部 <cron_snapshot> 块再收集 alert 内文（多块去空后用 "\n"
 * 拼接），没有 alert 时返回空串。正则复用 shared/constants 里的既有 pattern
 * source，只加 global 旗标——两处消费方对同一正文的提取结果逐字一致。
 */
export function extractCronAlertText(raw: string): string {
  const snapshotBlocks = new RegExp(CRON_AGENT_SNAPSHOT.TAG_PATTERN.source, 'gi');
  const alertBlocks = new RegExp(EXTERNAL_WATCH.ALERT_TAG_PATTERN.source, 'gi');
  const alerts = [...raw.replace(snapshotBlocks, '').matchAll(alertBlocks)]
    .map((match) => stripCronOutcomeLine(match[1]).trim())
    .filter(Boolean);
  return alerts.join('\n').trim();
}

export interface CronRunDigest {
  summary?: string;
  /** Original summary when the bounded preview omits text. */
  fullSummary?: string;
  artifacts: string[];
  notDone?: true;
}

/** The outcome marker in either form is a machine line (models also write `outcome: done`): it is never stored in a digest nor shown. */
const CRON_OUTCOME_LINE = /^[^\S\r\n]*outcome[^\S\r\n]*:[^\S\r\n]*(?:not_)?done[^\S\r\n]*$/i;

export function stripCronOutcomeLine(text: string): string {
  return text.replace(new RegExp(`${CRON_OUTCOME_LINE.source}(?:\\r?\\n)?`, 'gim'), '');
}

// Match a standalone label and its following spacer, never prose mentioning outcome.
// An unsuccessful read may have its only explanation after the label.
const OUTCOME_ASSESSMENT = /^\s*outcome\s*判定\s*[:：]\s*(.*)$/i;
// Match the entire verdict clause. A source-specific subject such as
// “邮件汇总任务” must not be mistaken for the overall “任务”.
const OVERALL_COMPLETION = /^(?:(?:本次|整体)?(?:任务)?\s*(?:已(?:成功)?)?完成(?:了任务)?|done|成功)$/i;
// Rule modifiers vary; the verdict starts after 规则 regardless of its qualifier.
const RULE_COMPLETION = /(?:^|规则)\s*(?:算作?|视为|判定为|认定为|属于)\s*已?完成$/;
// A successful read plus a scope explanation is itself an assessment, even
// when the model omits a final verdict. Separate guidance lines are untouched.
const SUCCESSFUL_READ = /(?:已(?:成功)?读取|读取成功|完成汇总)/;
const SKIPPED_SOURCE = /未连接|默认(?:规则)?[未不]读/;
const READ_FAILURE = /超时|中断|断开|出错|读取不到|拒绝|失败|报错|不可用/;

// A negated read or verdict outweighs any positive substring, even for another source.
const NEGATED_RESULT = /(?:未能?|没有?能?|无法|不能?)\s*(?:成功|完成|读取|读到)/;

function isCompletionAssessment(body: string): boolean {
  const verdict = body.replace(/[。.!！]+$/, '').split(/[，,。；;！!]/).at(-1)?.trim() ?? '';
  const sourceAssessment = SUCCESSFUL_READ.test(body) && SKIPPED_SOURCE.test(body);
  if (!sourceAssessment && !OVERALL_COMPLETION.test(verdict) && !RULE_COMPLETION.test(verdict)) return false;
  // The original report rules out a read failure and describes intentional skips.
  const evidence = body.replace(/(?:非|并非|不是)读取失败|默认(?:规则)?[未不]读取?/g, '');
  return !READ_FAILURE.test(evidence) && !NEGATED_RESULT.test(evidence);
}

export function cleanCronSummary(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const assessment = lines[i].match(OUTCOME_ASSESSMENT);
    if (!assessment) {
      kept.push(lines[i]);
      continue;
    }
    const reason = assessment[1].trim();
    if (reason && !isCompletionAssessment(reason)) {
      kept.push(reason);
      continue;
    }
    while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
  }
  return kept.join('\n').trim();
}

export function isIncompleteCronResult(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  const { permissionDenied, digest } = result as { permissionDenied?: unknown; digest?: Partial<CronRunDigest> };
  return isCronPermissionDeniedMarker(permissionDenied) || digest?.notDone === true;
}

// Both terminal states carry agent results, including alert and denial markers.
export function hasCronRunResult(status: CronJobExecution['status']): boolean {
  return status === 'completed' || status === 'incomplete';
}

export function isIncompleteCronExecution(execution: CronJobExecution): boolean {
  return execution.status === 'incomplete'
    || (execution.status === 'completed' && execution.runsOn !== 'cloud' && isIncompleteCronResult(execution.result));
}

export function readCronDigestReason(digest: unknown): string | undefined {
  if (typeof digest !== 'object' || digest === null) return undefined;
  const { fullSummary, summary } = digest as Partial<CronRunDigest>;
  const text = typeof fullSummary === 'string' ? fullSummary : summary;
  if (typeof text !== 'string') return undefined;
  const reason = cleanCronSummary(text).split(/\r?\n/).filter((line) => !/^\s*urgency\s*:/i.test(line) && !CRON_OUTCOME_LINE.test(line)).join('\n').trim();
  return reason || undefined;
}

interface CronRunGroup<T> {
  taskId: string;
  runs: T[];
  runCount: number;
  latestSessionId: string;
}

export interface CronRunGroups<T> {
  groups: Record<string, CronRunGroup<T>>;
  ungrouped: T[];
}

/**
 * Parse the first complete cron delivery digest. Malformed input is an empty
 * digest so an agent reply can never make cron execution persistence fail.
 */
export function parseCronRunDigest(text: unknown): CronRunDigest {
  if (typeof text !== 'string') return { artifacts: [] };

  try {
    const match = text.match(CRON_SUMMARY_BLOCK_PATTERN);
    if (!match) {
      return text.split(/\r?\n/).some((line) => CRON_NOT_DONE_LINE.test(line))
        ? { artifacts: [], notDone: true }
        : { artifacts: [] };
    }

    const artifacts: string[] = [];
    const summaryLines: string[] = [];
    let notDone = false;
    for (const line of match[1].split(/\r?\n/)) {
      if (CRON_NOT_DONE_LINE.test(line)) {
        notDone = true;
        continue;
      }
      if (CRON_OUTCOME_LINE.test(line)) continue;
      const artifactMatch = line.match(/^\s*artifact:\s*(\S.*)?\s*$/i);
      if (artifactMatch) {
        const artifact = artifactMatch[1]?.trim();
        if (artifact && artifacts.length < 10) artifacts.push(artifact);
        continue;
      }
      summaryLines.push(line);
    }

    const fullSummary = cleanCronSummary(summaryLines.join('\n'));
    const displaySummary = match[0].startsWith('[') ? readCronDigestReason({ summary: fullSummary }) ?? '' : fullSummary;
    const summary = truncateSummaryAtBoundary(displaySummary, 1000);
    return {
      ...(summary ? { summary } : {}),
      ...(summary !== fullSummary ? { fullSummary } : {}),
      ...(notDone ? { notDone: true } : {}),
      artifacts,
    };
  } catch {
    return { artifacts: [] };
  }
}

export type CronRunGroupable = {
  id: string;
  updatedAt: number;
  origin?: {
    kind: SessionOriginKind | string;
    id?: string;
  };
};

function taskOriginId(origin: CronRunGroupable['origin']): string | undefined {
  if (!origin || (origin.kind !== 'cron' && origin.kind !== 'heartbeat')) return undefined;
  const taskId = origin.id?.trim();
  return taskId || undefined;
}

/** Group cron/heartbeat sessions by their task origin while preserving other sessions. */
export function groupRunsByTask<T extends CronRunGroupable>(sessions: readonly T[]): CronRunGroups<T> {
  const grouped = new Map<string, Array<{ session: T; index: number }>>();
  const ungrouped: T[] = [];

  sessions.forEach((session, index) => {
    const taskId = taskOriginId(session.origin);
    if (!taskId) {
      ungrouped.push(session);
      return;
    }
    const runs = grouped.get(taskId) ?? [];
    runs.push({ session, index });
    grouped.set(taskId, runs);
  });

  const groups: Record<string, CronRunGroup<T>> = {};
  for (const [taskId, entries] of grouped) {
    entries.sort((a, b) => b.session.updatedAt - a.session.updatedAt || a.index - b.index);
    const runs = entries.map(({ session }) => session);
    groups[taskId] = {
      taskId,
      runs,
      runCount: runs.length,
      latestSessionId: runs[0].id,
    };
  }

  return { groups, ungrouped };
}

/** 待过目记录 → 它挂在哪条运行会话上（resultSessionId 优先，其次 config 标记）。 */
export function reviewSessionId(record: {
  resultSessionId?: string | null;
  config?: { pendingReview?: { resultSessionId?: string | null } | null } | null;
}): string | undefined {
  for (const candidate of [record.resultSessionId, record.config?.pendingReview?.resultSessionId]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return undefined;
}

/**
 * Count review records by cron/heartbeat task. Records that share a task origin
 * collapse to one. A record with no such session still counts, so an unlinked
 * review is not dropped.
 */
export function countPendingReviewByTask(
  records: readonly {
    resultSessionId?: string | null;
    config?: { pendingReview?: { resultSessionId?: string | null } | null } | null;
  }[],
  sessionsById: Readonly<Record<string, { origin?: CronRunGroupable['origin'] } | undefined>>,
): number {
  const seen = new Set<string>();
  let count = 0;
  for (const record of records) {
    const sessionId = reviewSessionId(record);
    const taskId = sessionId ? taskOriginId(sessionsById[sessionId]?.origin) : undefined;
    if (!taskId) {
      count += 1;
      continue;
    }
    if (seen.has(taskId)) continue;
    seen.add(taskId);
    count += 1;
  }
  return count;
}
