// ============================================================================
// Split cron/heartbeat assistant text into prose, alert bodies, and a summary.
// Machine tags stay out of the rendered string. Callers decide which sessions
// use this (origin kind cron or heartbeat).
// ============================================================================

import { CRON_EVENT_DECISIONS } from './constants/cronEventTrigger';
import { MAILBOX_DIGEST } from './constants/mailbox';
import { hideReceiptUrgency } from './cronReceiptPresentation';
import { cleanCronSummary, stripCronOutcomeLine } from './cronRunDigest';

interface CronRunMessageSegment {
  kind: 'text' | 'alert' | 'summary';
  text: string;
  artifacts: string[];
}

// The opener determines the kind. Even a mismatched closer ends the block
// so a malformed summary cannot swallow later alerts or delivery notices.
const CRON_MACHINE_BLOCK =
  /<cron_(snapshot|alert|summary)\b[^>]*>([\s\S]*?)(<\/cron_(?:snapshot|alert|summary)\s*>|$)|\[cron_summary\s*\]([\s\S]*?)\[\/cron_summary\s*\]/gi;
const ORPHAN_CRON_CLOSE = /<\/cron_(?:snapshot|alert|summary)\s*>/gi;

const ARTIFACT_LINE = /^\s*artifact:\s*(\S.*)?\s*$/i;
/** Per-event decision lines an event run ends with: ledger data (automation detail), never prose. */
const EVENT_DECISION_BLOCK = new RegExp(
  `<${CRON_EVENT_DECISIONS.DECISION_TAG}\\b[^>]*>[\\s\\S]*?</${CRON_EVENT_DECISIONS.DECISION_TAG}\\s*>`,
  'gi',
);
const MAILBOX_DIGEST_SUMMARY_BLOCK = new RegExp(
  `<${MAILBOX_DIGEST.SUMMARY_TAG}\\b[^>]*>[\\s\\S]*?(?:</${MAILBOX_DIGEST.SUMMARY_TAG}\\s*>|$)`,
  'gi',
);
const ARTIFACT_HEADER = /^\s*artifact:\s*/i;
const URGENCY_LINE = /^\s*urgency\s*:/i;

function pushText(segments: CronRunMessageSegment[], raw: string): void {
  const text = raw.replace(ORPHAN_CRON_CLOSE, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return;
  segments.push({ kind: 'text', text, artifacts: [] });
}

function summarySegment(body: string): CronRunMessageSegment {
  const artifacts: string[] = [];
  const lines: string[] = [];
  for (const line of stripCronOutcomeLine(body).split(/\r?\n/)) {
    if (URGENCY_LINE.test(line)) continue;
    const artifact = line.match(ARTIFACT_LINE);
    if (artifact) {
      const path = artifact[1]?.trim();
      if (path && artifacts.length < 10) artifacts.push(path);
      continue;
    }
    lines.push(line);
  }
  return { kind: 'summary', text: cleanCronSummary(lines.join('\n')), artifacts };
}

/**
 * Drop snapshot blocks, unwrap alert bodies, and turn each closed summary
 * into its own segment. An unclosed tag at the end is hidden (alert keeps
 * the body typed so far). Text with no machine tags comes back as one segment.
 */
export function splitCronRunMessage(source: string): CronRunMessageSegment[] {
  // The host also flattens these segments for archival. Keep display cleanup out of stored text.
  return parseCronRunMessage(source)
    .map(segment => ({ ...segment, text: hideReceiptUrgency(segment.text) }))
    .filter(segment => segment.text || segment.artifacts.length);
}

function parseCronRunMessage(source: string): CronRunMessageSegment[] {
  source = stripCronOutcomeLine(
    source.replace(EVENT_DECISION_BLOCK, '').replace(MAILBOX_DIGEST_SUMMARY_BLOCK, ''),
  );
  if (!source) return [];
  const segments: CronRunMessageSegment[] = [];
  let cursor = 0;
  for (const match of source.matchAll(CRON_MACHINE_BLOCK)) {
    const index = match.index ?? 0;
    const [, opener, body, closer, bracketSummary] = match;
    const kind = opener?.toLowerCase() ?? 'summary';
    const closed = Boolean(closer) || bracketSummary !== undefined;
    const summary = kind === 'summary' && closed ? summarySegment(body ?? bracketSummary) : null;
    const hasSummary = summary && (summary.text || summary.artifacts.length > 0);
    if (index > cursor) {
      const prose = source.slice(cursor, index);
      pushText(segments, hasSummary
        ? prose.replace(/(?:^|\r?\n)[ \t]*cron_summary:[ \t]*(?:\r?\n[ \t]*)*$/i, '')
        : prose);
    }
    if (kind === 'alert') {
      const text = stripCronOutcomeLine(body).trim();
      if (text) segments.push({ kind: 'alert', text, artifacts: [] });
    } else if (summary && hasSummary) {
      segments.push(summary);
    }
    cursor = index + match[0].length;
  }
  if (cursor < source.length) pushText(segments, source.slice(cursor));
  return segments;
}

/** Flatten a cron reply into user-facing prose without machine metadata. */
export function readableCronRunText(source: string): string {
  return parseCronRunMessage(source).map((segment) => (
    cleanCronSummary(segment.text)
      .split(/\r?\n/)
      .filter((line) => !URGENCY_LINE.test(line) && !ARTIFACT_HEADER.test(line))
      .join('\n')
      .trim()
  )).filter(Boolean).join('\n\n');
}

// buildCronAgentPrompt（src/host/cron/cronAgentPrompt.ts）在用户任务后面追加的
// 机器尾段以「空行 + 【当前时间】+ ISO 时间戳 + （UTC）。」开头。这个开头是
// host 侧拼出来的固定结构（toISOString 无空格），用户手打不出来；按它切割只可能
// 命中 cron 注入的尾段。事件触发 run 的事件载荷块拼在尾段之后，一起被切掉。
const CRON_PROMPT_TAIL_PATTERN = /\n\n【当前时间】\d{4}-\d{2}-\d{2}T[\d:.]+Z（UTC）。/;

/**
 * 用户气泡只显示任务本身：去掉 cron host 注入的时间锚点 / 快照 / 摘要指令尾段。
 * 只动展示，不动存储——发给模型的消息内容逐字节保持原样（含 fork 出的续聊子会话
 * 复制到的前缀）。没有尾段（普通会话、手输消息）时原样返回。
 */
export function stripCronPromptDecoration(source: string): string {
  const match = CRON_PROMPT_TAIL_PATTERN.exec(source);
  if (!match) return source;
  return source.slice(0, match.index).trimEnd();
}
