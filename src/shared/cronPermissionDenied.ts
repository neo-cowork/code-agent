// ============================================================================
// Cron Permission-Denied Marker — 「有命令没获批准且无产出」标记的形状守卫
// ----------------------------------------------------------------------------
// N-CRON-RUN-COMPLETED-BUT-DENIED：标记由 host 从工具结果推导（host/cron/
// cronPermissionDenied.ts），挂在执行结果与待过目记录上。消费端（通知门、
// 运行列表/详情、收件箱）读的都是 unknown / DB JSON 回读值，必须过形状守卫——
// 坏形状按「没有标记」处理（回落绿色成功态），不让旧数据或脏数据炸渲染。
// ============================================================================

import type {
  CronPermissionDeniedMarker,
  CronPermissionDeniedReason,
} from './contract/sessionAutomation';

const REASONS: readonly CronPermissionDeniedReason[] = ['user', 'timeout', 'cancelled', 'other'];

export function isCronPermissionDeniedMarker(value: unknown): value is CronPermissionDeniedMarker {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.count !== 'number' || !Number.isFinite(record.count) || record.count < 1) return false;
  if (record.partialReport !== undefined && typeof record.partialReport !== 'boolean') return false;
  if (!Array.isArray(record.steps) || record.steps.length === 0) return false;
  return record.steps.every((step) => {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) return false;
    const stepRecord = step as Record<string, unknown>;
    return typeof stepRecord.tool === 'string'
      && typeof stepRecord.summary === 'string'
      && (REASONS as readonly string[]).includes(stepRecord.reason as string);
  });
}

/** 每一步都是用户亲手拒绝：host 据此把紧急档封顶为 fyi，renderer 据此以落库档为准。 */
export function isUserOnlyCronDenial(value: unknown): value is CronPermissionDeniedMarker {
  return isCronPermissionDeniedMarker(value) && value.steps.every((step) => step.reason === 'user');
}

// ----------------------------------------------------------------------------
// 被拒原因的大白话（zh/en 各四条，单一真源 · Rework r2）：host 完成通知
// （cron/cronFailurePolicy）与 renderer 详情句（i18n/cronCenter 的
// permissionDeniedReason* 四键）用同一组词——host 读不了 renderer i18n，故放
// shared。改措辞只改这里，两侧同步变。
// ----------------------------------------------------------------------------
const REASON_TEXT: Record<CronPermissionDeniedReason, { zh: string; en: string }> = {
  user: { zh: '你当时拒绝了它', en: 'you declined it' },
  timeout: { zh: '等批准超时，没有人处理', en: 'nobody approved it in time' },
  cancelled: { zh: '运行被取消或重启，批准被作废', en: 'the run was cancelled or restarted, voiding the approval' },
  other: { zh: '审批链路出问题，按安全默认拒绝了', en: 'the approval chain failed and it was denied for safety' },
};

const REASON_JOINER = { zh: '、', en: ', ' } as const;

export function cronPermissionDeniedReasonText(
  reason: CronPermissionDeniedReason,
  language: 'zh' | 'en',
): string {
  return REASON_TEXT[reason][language];
}

const RUN_SENTENCE = {
  zh: '有操作没有获批准（{reason}），这次运行没有产出。',
  en: 'An action was not approved ({reason}); this run produced nothing.',
} as const;

const CLOUD_RUN_SENTENCE = {
  zh: '有操作没有获批准（{reason}），云端没有执行这一步。',
  en: 'An action was not approved ({reason}), so it did not run in the cloud.',
} as const;

const PARTIAL_RUN_SENTENCE = {
  zh: '已生成部分报告；有步骤未获批准（{reason}），可在详情中批准后补跑。',
  en: 'Partial report ready; a step was not approved ({reason}) and can be re-run after you approve it.',
} as const;

/**
 * 运行记录行与完成通知共用的一句话：每种被拒原因一句，不引用被拒步骤原文
 * （步骤摘要常是整条 shell 命令或路径，只在运行详情里给出）。
 */
export function cronPermissionDeniedRunSentence(
  marker: CronPermissionDeniedMarker,
  language: 'zh' | 'en',
  runsOn?: 'local' | 'cloud',
): string {
  const reasons = [...new Set(marker.steps.map((step) => step.reason))];
  if (runsOn === 'cloud') {
    if (reasons.length === 0) return '';
    const joined = reasons.map((reason) => cronPermissionDeniedReasonText(reason, language)).join(REASON_JOINER[language]);
    return CLOUD_RUN_SENTENCE[language].replace('{reason}', joined);
  }
  if (marker.partialReport) {
    if (reasons.length === 0) return '';
    const joined = reasons.map((reason) => cronPermissionDeniedReasonText(reason, language)).join(REASON_JOINER[language]);
    return PARTIAL_RUN_SENTENCE[language].replace('{reason}', joined);
  }
  return reasons
    .map((reason) => RUN_SENTENCE[language].replace('{reason}', cronPermissionDeniedReasonText(reason, language)))
    .join(' ');
}

const TIMESTAMP_COMMAND_PATTERN =
  /`date(?:\s+[^`\r\n]+)?`|\bdate\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+)(?:\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+))*/i;

const RAW_SHELL_COMMAND_PATTERN =
  /`(?:date|bash|sh|zsh|ls|cat|curl|wget|git|python3?|node|npm|rg|grep|find|rm|mv|cp|mkdir|chmod|chown|sed|awk|echo|uname|env|pwd|touch|exec)(?:\s+[^`\r\n]*)?`|\b(?:date|bash|sh|zsh|ls|cat|curl|wget|git|python3?|node|npm|rg|grep|find|rm|mv|cp|mkdir|chmod|chown|sed|awk|echo|uname|env|pwd|touch|exec)\s+(?:-[a-zA-Z0-9]+|--[a-zA-Z0-9-]+|\+[^\s，。；;,.!！?？]+|\/[^\s，。；;,.!！?？]+)/i;

const DENIAL_VALUE_SOURCE =
  '(?:user[-_]denied|approval[-_](?:denied|rejected|timeout|expired)|permission[-_]?denied|CLOUD_CRON_APPROVAL_EXPIRED)';
const DENIAL_TOKEN = new RegExp(`\\b${DENIAL_VALUE_SOURCE}\\b`, 'i');
const ALLOW_ONCE_SOURCE = 'allow[-_]once';
const ALLOW_ONCE_TOKEN = new RegExp(`\\b${ALLOW_ONCE_SOURCE}\\b`, 'gi');
const COMPLETION_STATUS_SOURCE = 'completion[-_]?status';
const OTHER_WIRE_TOKEN = new RegExp(`\\b(?:${ALLOW_ONCE_SOURCE}|${COMPLETION_STATUS_SOURCE})\\b|\`exec\``, 'i');
const COMMANDS = new RegExp(TIMESTAMP_COMMAND_PATTERN.source + '|' + RAW_SHELL_COMMAND_PATTERN.source, 'gi');

function quotedOrBare(source: string): string {
  return `(?:"${source}"|'${source}'|\`${source}\`|\\b${source}\\b)`;
}

const ANNOTATION_SEP = '\\s*[:：=]\\s*';
const ANNOTATION_VALUE =
  '(?:"[^"\\r\\n]{1,64}"|\'[^\'\\r\\n]{1,64}\'|`[^`\\r\\n]{1,64}`|[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)*|[^\\s，,；;。\\.!！?？)）\\]】}"\'`—–:：=]+)';
const WIRE_META_KEY =
  '(?:decision|approval(?:[-_]?(?:decision|status|result|outcome))?|status|reason|error|feedback|outcome|result)';

const WIRE_ANNOTATION_PATTERN = new RegExp(
  [
    `${quotedOrBare(COMPLETION_STATUS_SOURCE)}(?:${ANNOTATION_SEP}${ANNOTATION_VALUE})?`,
    `${quotedOrBare(WIRE_META_KEY)}${ANNOTATION_SEP}${quotedOrBare(ALLOW_ONCE_SOURCE)}`,
    `${quotedOrBare(ALLOW_ONCE_SOURCE)}${ANNOTATION_SEP}${ANNOTATION_VALUE}`,
    `${quotedOrBare(WIRE_META_KEY)}${ANNOTATION_SEP}${quotedOrBare(DENIAL_VALUE_SOURCE)}`,
    `${quotedOrBare(DENIAL_VALUE_SOURCE)}${ANNOTATION_SEP}${ANNOTATION_VALUE}`,
    `${quotedOrBare('tool')}${ANNOTATION_SEP}(?:\`exec\`|"exec"|'exec')`,
  ].join('|'),
  'i',
);

const WRAPPER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
  ['【', '】'],
  ['{', '}'],
  ['`', '`'],
  ['"', '"'],
  ["'", "'"],
];

const OPENING_BRACKET_RE = /[（([【{][ \t]*$/;
const CLOSING_BRACKET_RE = /^[ \t]*[）)\]】}]/;
const TRAILING_SEP_RE = /(?:[ \t]*[，,；;、—–|/]|[ \t]+-)[ \t]*$/;
const LEADING_SEP_RE = /^[ \t]*(?:[，,；;、—–|/]|-[ \t]+)[ \t]*/;
const TERMINAL_PUNCT_RE = /^[ \t]*[。.!！?？]/;
const TRAILING_TERMINAL_PUNCT_RE = /[。.!！?？][ \t]*$/;

function removeSpanCleanly(text: string, start: number, end: number): string {
  let before = text.slice(0, start);
  let after = text.slice(end);

  let unwrapped = true;
  while (unwrapped) {
    unwrapped = false;
    const beforeTrim = before.replace(/[ \t]+$/, '');
    const afterTrim = after.replace(/^[ \t]+/, '');
    for (const [open, close] of WRAPPER_PAIRS) {
      if (beforeTrim.endsWith(open) && afterTrim.startsWith(close)) {
        before = beforeTrim.slice(0, -open.length);
        after = afterTrim.slice(close.length);
        unwrapped = true;
        break;
      }
    }
  }

  const beforeEmpty = before.trim().length === 0;
  const afterEmpty = after.trim().length === 0;
  const beforeOpens = OPENING_BRACKET_RE.test(before);
  const afterCloses = CLOSING_BRACKET_RE.test(after);
  const beforeHasSep = TRAILING_SEP_RE.test(before);
  const afterHasSep = LEADING_SEP_RE.test(after);

  if (beforeEmpty || beforeOpens) {
    before = before.replace(/[ \t]+$/, '');
    if (afterHasSep) {
      after = after.replace(LEADING_SEP_RE, '');
    } else if (beforeEmpty) {
      after = after.replace(/^[ \t]*[。.!！?？]+/, '').replace(/^[ \t]+/, '');
    } else {
      after = after.replace(/^[ \t]+/, '');
    }
  } else if (afterEmpty || afterCloses || TERMINAL_PUNCT_RE.test(after)) {
    if (beforeHasSep) {
      before = before.replace(TRAILING_SEP_RE, '');
    } else if (TRAILING_TERMINAL_PUNCT_RE.test(before) && TERMINAL_PUNCT_RE.test(after)) {
      after = after.replace(/^[ \t]*[。.!！?？]+/, '');
    }
    before = before.replace(/[ \t]+$/, '');
    after = after.replace(/^[ \t]+/, '');
  } else if (beforeHasSep && afterHasSep) {
    const beforeIsSemicolon = /[；;][ \t]*$/.test(before);
    const afterIsSemicolon = /^[ \t]*[；;]/.test(after);
    if (beforeIsSemicolon && !afterIsSemicolon) {
      after = after.replace(LEADING_SEP_RE, '');
    } else {
      before = before.replace(TRAILING_SEP_RE, '');
      after = after.replace(/^[ \t]+/, '');
    }
  } else if (afterHasSep && /^[ \t]*[，,；;、]/.test(after)) {
    before = before.replace(/[ \t]+$/, '');
    after = after.replace(/^[ \t]+/, '');
  } else if (/[ \t]+$/.test(before) && /^[ \t]+/.test(after)) {
    before = before.replace(/[ \t]+$/, '');
    after = ' ' + after.replace(/^[ \t]+/, '');
  }

  return before + after;
}

function stripWireAnnotations(text: string): string {
  let current = text;
  for (;;) {
    const match = WIRE_ANNOTATION_PATTERN.exec(current);
    if (!match || match[0].length === 0) return current;
    current = removeSpanCleanly(current, match.index, match.index + match[0].length);
  }
}

const TRAILING_DENIAL_STUB_PATTERN =
  /^(?:(?:该|此|上述)?(?:命令|指令|步骤|操作)?(?:已?被拒绝|未获批准|未能?运行|未能?执行|已跳过|被跳过|没有运行|没有执行)|(?:and\s+)?(?:the\s+)?(?:command|step|action)?\s*(?:was\s+)?(?:not\s+run|did\s+not\s+run|was\s+skipped|skipped|not\s+executed))$/i;

const AFTER_COMMAND_DENIAL_GLUE =
  /^\s*(?:(?:(?:的)?(?:步骤|命令|操作))?\s*(?:时)?(?:收到|被|返回|遇到|触发)?|(?:(?:step|call|command|action)\s+)?(?:was|got|returned|received)|[:：])?\s*$/i;

const CLAUSE_CONNECTORS =
  /\b(?:and\s+then|but|and|then|while|when|before|after|yet|however)\b|但是?|不过|然而|并且|(?<!合)并(?![行发列非不])|然后|接着|随后|而且|(?<![尚暂])且|同时|以及|之后|以后|(?<![之以最随])后(?=(?:尝试|试图|准备)?(?:执行|运行|调用|使用|用))/gi;

const ACTION_INTRODUCER =
  /(?:(?:尝试|试图|准备|打算|继续|开始)?(?:执行|运行|调用|使用|用|通过)|\s+(?:using|via|with|running|executing|calling))\s*$/i;

const PURE_FILLER_ACTION =
  /^(?:(?:尝试|试图|准备|打算|开始|继续|再次|重新|随后|接着|然后|另外|同时|顺便|并|再|又|在|去|想|要|用|通过|使用|执行|运行|调用)+|(?:the|a|an|this|that|it|then|also|next|later|trying|attempting|running|executing|calling|using|via|with|to|in|on|at|for|of|by)(?:\s+(?:to|the|a|an|run|execute|call|use|step|command|action))*)$/i;

const COMPLETED_OR_CLAUSE_PHRASE =
  /(?:^|[\s，,])(?:已|已经|完成|完毕|整理|汇总|生成|保存|写入|导出|发送|更新|创建|处理|统计|记录|读取|获取|收到|通过|标注|发现|列出)|[了过完]|\b(?:[a-z]{3,}ed|wrote|built|sent|ran|found|read|done|ready|has|have|had|was|were|is|are|it|them|this|that|today'?s)\b/i;

const PURE_STEP_NAME_ZH = /^[\u4e00-\u9fff]{2,8}$/;
const PURE_STEP_NAME_EN = /^[A-Z][a-zA-Z0-9-]*(?:\s+[a-zA-Z0-9-]+){0,2}$/;

function hasRawCommandOrWireState(text: string): boolean {
  return TIMESTAMP_COMMAND_PATTERN.test(text)
    || RAW_SHELL_COMMAND_PATTERN.test(text)
    || DENIAL_TOKEN.test(text)
    || OTHER_WIRE_TOKEN.test(text);
}

function isTrailingDenialStub(text: string): boolean {
  const normalized = text.trim().replace(/[。.!！?？；;，,]+$/g, '').trim();
  return normalized.length === 0 || TRAILING_DENIAL_STUB_PATTERN.test(normalized);
}

function isPureStepName(name: string): boolean {
  if (!name || hasRawCommandOrWireState(name)) return false;
  if (PURE_FILLER_ACTION.test(name)) return false;
  if (COMPLETED_OR_CLAUSE_PHRASE.test(name)) return false;
  if (/[0-9，,；;。！？!?:：()（）]/.test(name)) return false;
  return PURE_STEP_NAME_ZH.test(name) || PURE_STEP_NAME_EN.test(name);
}

interface CloudDeniedSummaryCopy {
  timestamp: string;
  action: string;
  command: string;
  allowOnce: string;
  user: string;
  timeout: string;
  other: string;
  separator: string;
  afterSentence: string;
}

function replaceCommandsAndWireTokens(text: string, copy: CloudDeniedSummaryCopy): string {
  let replaced: string;
  if (/^the\s+/i.test(copy.command)) {
    const pattern = new RegExp(`(?:\\bthe\\s+)?(?:${COMMANDS.source})`, 'gi');
    replaced = text.replace(pattern, (match) =>
      /^The\s+/.test(match) ? copy.command[0].toUpperCase() + copy.command.slice(1) : copy.command,
    );
  } else {
    replaced = text.replace(COMMANDS, copy.command);
  }
  return replaced.replace(ALLOW_ONCE_TOKEN, copy.allowOnce);
}

// A marker identifies a run, not a specific command. Only name a step when
// its own clause associates an unambiguous step label directly with the denial.
function splitDeniedStep(before: string, copy: CloudDeniedSummaryCopy) {
  const command = [...before.matchAll(COMMANDS)].at(-1);
  if (!command || !AFTER_COMMAND_DENIAL_GLUE.test(before.slice(command.index + command[0].length))) {
    return { subject: copy.action, kept: before };
  }
  const defaultSubject = TIMESTAMP_COMMAND_PATTERN.test(command[0]) ? copy.timestamp : copy.action;
  // Keep any preceding result, including one joined in the same clause.
  const lead = before.slice(0, command.index);
  const connector = [...lead.matchAll(CLAUSE_CONNECTORS)].at(-1);
  const rawResult = connector ? lead.slice(0, connector.index) : '';
  const result = rawResult.trim() ? rawResult : '';
  const action = (connector ? lead.slice(connector.index + connector[0].length) : lead).trim();
  const name = action.match(/^(.+?)(?:执行|运行|调用|\s+(?:using|via|with))$/i)?.[1]?.trim();
  if (name && isPureStepName(name)) return { subject: name, kept: result };
  if (connector) return { subject: defaultSubject, kept: result };
  if (!action || PURE_FILLER_ACTION.test(action)) return { subject: defaultSubject, kept: '' };
  return {
    subject: defaultSubject,
    kept: action.replace(ACTION_INTRODUCER, '').trim(),
  };
}

/**
 * Display-only cleanup for cloud runs that already carry a structured
 * `permissionDenied` marker: preserves substantive summary text while
 * replacing raw shell commands or wire states with natural language in the
 * selected UI language. Never called without a structured marker.
 */
export function formatCloudPermissionDeniedSummary(
  summary: string,
  marker: CronPermissionDeniedMarker,
  copy: CloudDeniedSummaryCopy,
): string {
  if (!summary.trim() || !hasRawCommandOrWireState(summary)) return summary;
  const allTimeout = marker.steps.every((step) => step.reason === 'timeout');
  const sentence = isUserOnlyCronDenial(marker) ? copy.user : allTimeout ? copy.timeout : copy.other;
  const subjects = new Set<string>();
  const rawLines = summary.split(/\r?\n/);
  const keptLines: string[] = [];
  for (const line of rawLines) {
    if (!hasRawCommandOrWireState(line)) {
      keptLines.push(line);
      continue;
    }
    const sanitizedLine = stripWireAnnotations(line);
    if (!sanitizedLine.trim()) continue;
    const kept: string[] = [];
    let afterDenial = false;
    // Use zero-width boundaries. Punctuation and spaces in numbers, URLs and
    // ordinary prose must survive exactly as received.
    for (const clause of sanitizedLine.split(/(?<=[，,；;。！？!?])|(?<=\.)(?=\s)/)) {
      const denial = DENIAL_TOKEN.exec(clause);
      let content = clause;
      if (denial) {
        const { subject, kept: prefix } = splitDeniedStep(clause.slice(0, denial.index), copy);
        subjects.add(subject);
        const tail = clause.slice(denial.index + denial[0].length);
        const purePunct = /^[，,；;。！？!?]+$/.test(tail.trim());
        content = isTrailingDenialStub(tail)
          ? (prefix.trim() && purePunct ? prefix.trimEnd() + tail.trim() : prefix)
          : prefix + tail;
        afterDenial = true;
      } else if (afterDenial && isTrailingDenialStub(clause)) continue;
      // A different step may have succeeded. Hide command syntax and wire tokens, keep its result.
      const safe = replaceCommandsAndWireTokens(content, copy);
      if (safe) kept.push(safe);
    }
    const cleaned = kept.join('').replace(/[；;，,\s]+$/g, '');
    if (cleaned) keptLines.push(cleaned);
  }
  const subject = subjects.size === 1 ? [...subjects][0] : copy.action;
  const replacement = sentence.replace('{step}', () => subject);
  if (keptLines.length === 0) return replacement;
  if (rawLines.length > 1) return [...keptLines, replacement].join('\n');
  const head = keptLines[0];
  return head + (/[。！？.!?]$/.test(head) ? copy.afterSentence : copy.separator) + replacement;
}
