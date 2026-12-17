// ============================================================================
// Cron event decision text
// ----------------------------------------------------------------------------
// The host persists the stable `stored` form. The renderer reverse-matches that
// same table so existing rows and newly written rows share localized UI copy.
// Text that does not match a host template is model-authored and passes through.
// ============================================================================

type CronEventDecisionTextLanguage = 'zh' | 'en';

type CronEventDecisionTextKey =
  | 'channelChatRule'
  | 'channelAnyChatRule'
  | 'channelChatRuleWithoutAccount'
  | 'channelAnyChatRuleWithoutAccount'
  | 'mailRule'
  | 'webhookRule'
  | 'missingDecisions'
  | 'missingReason'
  | 'mismatchedDecisionIds'
  | 'queueOverflow'
  | 'carryLimit'
  | 'automationInactive'
  | 'senderNotAllowed'
  | 'modelAct'
  | 'modelIgnore'
  | 'runFailedWithCause'
  | 'runFailedWithoutCause'
  | 'observeIntercepted'
  | 'observeActionIntercepted'
  | 'channelReplyTool'
  | 'replyEventTool'
  | 'noOutboundAction'
  | 'runQuiet'
  | 'prefilterSkipped'
  | 'prefilterUnavailable'
  | 'prefilterBodyUnavailable'
  | 'shutdownAbandoned'
  | 'runReported';

type TextParams = Readonly<Record<string, string | number>>;

interface DecisionTextTemplate {
  key: CronEventDecisionTextKey;
  stored: string;
  zh: string;
  en: string;
  /** Previously persisted forms, recognized on read without rewriting stored rows. */
  legacyStored?: readonly string[];
  /** Parameters that are themselves another host-authored decision string. */
  nested?: readonly string[];
}

const TEMPLATES: readonly DecisionTextTemplate[] = [
  {
    key: 'observeActionIntercepted',
    stored: 'outbound action {tool} intercepted in observe mode',
    legacyStored: ['observe mode: {tool} intercepted before sending'],
    zh: '仅观察模式：已拦下「{tool}」，没有真的发出去',
    en: 'Observe mode stopped "{tool}"; nothing was sent',
    nested: ['tool'],
  },
  {
    key: 'channelReplyTool',
    stored: 'channel_reply',
    legacyStored: ['channel reply'],
    zh: '通道回复',
    en: 'Channel reply',
  },
  {
    // reply_to_event 的台账工具名（N-TRIGGER-OBSERVE-ACTION-CONTRACT-DESIGN）：host 存原始
    // 工具名，renderer 反查本表把它翻成用户可读动作名，不裸奔英文内部工具名。
    key: 'replyEventTool',
    stored: 'reply_to_event',
    zh: '回复事件消息',
    en: 'Event reply',
  },
  {
    key: 'channelChatRule',
    stored: 'channel message · account {account} · chat {chat}',
    zh: '通道消息 · 账号 {account} · 会话 {chat}',
    en: 'Channel message · account {account} · chat {chat}',
  },
  {
    key: 'channelAnyChatRule',
    stored: 'channel message · account {account} · any chat',
    zh: '通道消息 · 账号 {account} · 任意会话',
    en: 'Channel message · account {account} · any chat',
  },
  {
    key: 'channelChatRuleWithoutAccount',
    stored: 'channel message · chat {chat}',
    zh: '通道消息 · 会话 {chat}',
    en: 'Channel message · chat {chat}',
  },
  {
    key: 'channelAnyChatRuleWithoutAccount',
    stored: 'channel message · any chat',
    zh: '通道消息 · 任意会话',
    en: 'Channel message · any chat',
  },
  {
    key: 'mailRule',
    stored: 'mail message · account {account} · mailbox {mailbox}',
    zh: '邮件 · 账号 {account} · 收件箱 {mailbox}',
    en: 'Mail · account {account} · inbox {mailbox}',
  },
  {
    key: 'webhookRule',
    stored: 'webhook delivery · per-job hook URL',
    zh: 'Webhook 投递 · 此自动化的专用链接',
    en: 'Webhook delivery · this automation\'s dedicated link',
  },
  {
    key: 'missingDecisions',
    stored: 'run result carried no eventDecisions field',
    zh: '运行结果里没有逐事件判断',
    en: 'The run did not report a decision for each event',
  },
  {
    key: 'missingReason',
    stored: 'no per-event reason stated',
    zh: '模型没有说明每个事件的原因',
    en: 'The model gave no reason for this event',
  },
  {
    key: 'mismatchedDecisionIds',
    stored: 'stated decisions did not match this event id (stated ids: {ids})',
    zh: '模型给出的事件编号与这个事件不匹配',
    en: 'The model\'s event reference did not match this event',
  },
  {
    key: 'queueOverflow',
    stored: 'pending queue overflow (limit {limit}); oldest event dropped',
    zh: '待处理事件超过 {limit} 条，最早的一条已丢弃',
    en: 'More than {limit} events were waiting, so the oldest was dropped',
  },
  {
    key: 'carryLimit',
    stored: 'per-run carry limit ({limit} events) exceeded',
    zh: '单次运行最多处理 {limit} 个事件，超出的事件已丢弃',
    en: 'This run exceeded its {limit}-event limit, so the extra event was dropped',
  },
  {
    key: 'automationInactive',
    stored: 'automation was disabled or removed before the batch ran',
    zh: '这批事件运行前，自动化已停用或移除',
    en: 'The automation was disabled or removed before this batch ran',
  },
  {
    key: 'senderNotAllowed',
    stored: 'sender not allowed',
    zh: '已忽略：发件人不在允许名单里',
    en: 'Ignored: sender not on the list',
  },
  { key: 'modelAct', stored: 'model chose to act', zh: '模型决定执行', en: 'The model chose to act' },
  { key: 'modelIgnore', stored: 'model chose to ignore', zh: '模型决定忽略', en: 'The model chose to ignore' },
  {
    key: 'observeIntercepted',
    stored: 'outbound action intercepted in observe mode ({why})',
    zh: '这个事件本会触发对外操作，但仅观察模式已拦下；{why}',
    en: 'This event would have triggered an outbound action, but observe mode stopped it; {why}',
    nested: ['why'],
  },
  {
    key: 'noOutboundAction',
    stored: 'no outbound action attempted ({why})',
    zh: '这个事件未触发任何对外操作；{why}',
    en: 'This event did not trigger any outbound action; {why}',
    nested: ['why'],
  },
  {
    key: 'runQuiet',
    stored: 'run stayed quiet (no alert; {why})',
    zh: '本次运行未发出提醒；{why}',
    en: 'The run stayed quiet and sent no alert; {why}',
    nested: ['why'],
  },
  {
    key: 'runReported',
    stored: 'run completed and reported ({why})',
    zh: '本次运行已完成并报告结果；{why}',
    en: 'The run completed and reported a result; {why}',
    nested: ['why'],
  },
  {
    key: 'prefilterSkipped',
    stored: 'skipped by prefilter: {why}',
    zh: '预筛跳过：{why}',
    en: 'Skipped by the pre-check: {why}',
  },
  {
    key: 'prefilterUnavailable',
    stored: 'prefilter could not judge this batch ({cause}); ran it unfiltered',
    zh: '预筛没能判断这批消息（{cause}），已原样交给自动化处理',
    en: 'The pre-check could not judge this batch ({cause}), so it was handled unfiltered',
  },
  {
    key: 'prefilterBodyUnavailable',
    stored: 'prefilter skipped: could not read the email body',
    zh: '没能读取邮件正文，已跳过预筛，直接交给自动化处理',
    en: 'The email body could not be read, so the pre-check was skipped and the email was handled directly',
  },
  {
    key: 'shutdownAbandoned',
    stored: 'shutdown abandoned: the app stopped before this event was handled',
    zh: '应用在处理这个事件之前停止了',
    en: 'The app stopped before this event was handled',
  },
  {
    key: 'runFailedWithCause',
    stored: 'run {status}: {cause}',
    zh: '运行未完成（{status}）：{cause}',
    en: 'Run {status}: {cause}',
  },
  {
    key: 'runFailedWithoutCause',
    stored: 'run {status}',
    zh: '运行未完成（{status}）',
    en: 'Run {status}',
  },
];

const BY_KEY = new Map(TEMPLATES.map((template) => [template.key, template]));
const PLACEHOLDER = /\{([a-z][a-zA-Z0-9]*)\}/g;

function render(template: string, params: TextParams): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => String(params[name] ?? ''));
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HOST_RUN_STATUS_PATTERN = '(?:failed to start|pending|running|cancelled|paused|interrupted|failed)';

function matcherFor(template: string): { regex: RegExp; names: string[] } {
  const names: string[] = [];
  let pattern = '^';
  let cursor = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    pattern += escapeRegex(template.slice(cursor, match.index));
    pattern += match[1] === 'status' ? `(${HOST_RUN_STATUS_PATTERN})` : '([\\s\\S]*?)';
    names.push(match[1]);
    cursor = (match.index ?? 0) + match[0].length;
  }
  pattern += `${escapeRegex(template.slice(cursor))}$`;
  return { regex: new RegExp(pattern), names };
}

const MATCHERS = TEMPLATES.flatMap((template) => (
  [template.stored, ...template.legacyStored ?? []].map((stored) => ({ template, ...matcherFor(stored) }))
));

/** Build the stable English text persisted by the host. */
export function buildCronEventDecisionText(key: CronEventDecisionTextKey, params: TextParams = {}): string {
  const template = BY_KEY.get(key);
  if (!template) return '';
  return render(template.stored, params);
}

function localizedStatus(status: string, language: CronEventDecisionTextLanguage): string {
  if (language === 'en') return status;
  const statuses = {
    pending: { zh: '等待中' },
    running: { zh: '运行中' },
    failed: { zh: '失败' },
    cancelled: { zh: '已取消' },
    paused: { zh: '已暂停' },
    interrupted: { zh: '已中断' },
    'failed to start': { zh: '未能启动' },
  } as const;
  const known = statuses[status as keyof typeof statuses];
  return known ? known.zh : status;
}

const INTERNAL_IDENTIFIER_PATTERN = /`?\breply_to_event\b`?|`?\bmail_send\b`?|\bobserve(?:[- ]only)?\s*(?:mode|模式)|\bauto\s*(?:mode|模式)/gi;

const INTERNAL_IDENTIFIER_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  reply_to_event: { zh: '回复事件消息', en: 'event reply' },
  mail_send: { zh: '发送邮件', en: 'send mail' },
  observemode: { zh: '仅观察模式', en: 'observe-only mode' },
  automode: { zh: '自动模式', en: 'auto mode' },
};

/** Replace internal tool/mode identifiers in model-authored text with user-facing labels (single pass, idempotent). */
export function scrubInternalIdentifiers(text: string, language: CronEventDecisionTextLanguage): string {
  return text.replace(INTERNAL_IDENTIFIER_PATTERN, (match) => {
    const lower = match.toLowerCase().replace(/`/g, '');
    const key = lower.startsWith('observe')
      ? 'observemode'
      : lower.startsWith('auto') ? 'automode' : lower;
    return INTERNAL_IDENTIFIER_LABELS[key][language];
  });
}

/** Localize a host-authored row; model-authored text only has internal identifiers scrubbed. */
export function localizeDecisionText(text: string, language: CronEventDecisionTextLanguage): string {
  const host = localizeHostDecisionText(text, language);
  return host === null ? scrubInternalIdentifiers(text, language) : host;
}

function localizeHostDecisionText(text: string, language: CronEventDecisionTextLanguage): string | null {
  for (const { template, regex, names } of MATCHERS) {
    const match = regex.exec(text);
    if (!match) continue;
    const params: Record<string, string> = {};
    names.forEach((name, index) => {
      const value = match[index + 1] ?? '';
      params[name] = template.nested?.includes(name)
        ? localizeDecisionText(value, language)
        : name === 'status' ? localizedStatus(value, language) : value;
    });
    return render(template[language], params);
  }
  return null;
}
