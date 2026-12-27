import { formatDateTime } from '../../../../utils/formatDateTime';
import type { CreateCronJobInput } from '../../../../services/cronClient';
import { CRON_EVENT_TRIGGER, CRON_SOURCE_CHAT_CONTEXT } from '@shared/constants';
import { humanizeEverySchedule, type CronHumanLang } from '@shared/cronHumanize';
import { estimateScheduleRuns } from '@shared/cronScheduleEstimate';
import { buildStandingRefreshJobInput, getArtifactRefreshMetadata, type StandingRefreshCadence } from '@shared/artifactStandingRefresh';
import { cronWriteScopeFolder } from '@shared/cronWriteScope';
import type { CronJobExecution } from '@shared/contract/cron';
import { withChangeTracking } from '../../cron/CronChangeTracking';
import type { PendingScheduleDraft, ScheduleRestatement } from './useScheduleDraft';
import { formatCronScheduleLabelWithZone } from '../../../../utils/formatCronJobTime';
import { mailboxDisplayName } from '../../../../utils/mailboxDisplayName';
import { languages } from '../../../../i18n';
import { formatScheduleRunCount } from '../../../../i18n/cronScheduleEstimate';
import { formatRunCostUsd, redactCronDisplayText } from '../../cron/types';
import { toDisplayPath } from '../../../../utils/displayPath';

interface ScheduleConfirmLabels {
  what: string;
  targetArtifact?: string;
  when: string;
  notifyWhen: string;
  sourceChat?: string;
  sourceChatCurrent?: string;
  sourceChatValue?: (title: string, maxMessages: number) => string;
  result: string;
  fallbackWhat: string;
  fallbackNotifyWhen: string;
  reviewInbox: string;
}

/** event 草案专属行（监听哪个群/邮箱 / 单次预算）的文案：确认卡从 cronCenter 组进来传。 */
export interface ScheduleEventConfirmLabels {
  group: string;
  groupFallback: string;
  groupAnyChat: string;
  budget: string;
  /** mail 草案：「监听哪个邮箱」行标签。 */
  mail: string;
  /** mail 草案：账号未选时的兜底值。 */
  mailFallback: string;
  /** mail 草案：行值前缀（「新邮件 · 账号 · 邮箱」里的第一段）。 */
  mailTrigger: string;
}

interface ScheduleConfirmRow {
  key: 'what' | 'targetArtifact' | 'when' | 'estimate' | 'notifyWhen' | 'sourceChat' | 'result' | 'group' | 'budget' | 'mail';
  label: string;
  value: string;
  hint?: string;
}

export interface NormalizedScheduleDraft {
  input: CreateCronJobInput;
  restatement: ScheduleRestatement | undefined;
  /** event 草案：用户原话里的群名提示（从草案顶层剥离，不进 createJob 载荷）。 */
  eventGroupName: string | undefined;
}

// LLM 草案是不可信 JSON，确认卡渲染路径不允许直接解引用草案字段（会 TypeError 炸到全局错误页）。
// 统一口径：展示用字符串字段非字符串一律当缺失，交给兜底文案；结构性必需字段缺失 → null，
// 调用方走 scheduleDraftInvalid 错误提示，不渲染卡片。
function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const EVERY_SCHEDULE_UNITS: ReadonlySet<string> = new Set(['seconds', 'minutes', 'hours', 'days']);

const KNOWN_ACTION_TYPES: ReadonlySet<string> = new Set([
  'shell', 'tool', 'agent', 'webhook', 'ipc', 'memory-consolidation', 'role-wake',
]);

// restatement 两子字段一起校验：任一非字符串/为空就整组放弃，两行分别走各自兜底。
function readRestatement(value: unknown): ScheduleRestatement | undefined {
  if (!isPlainObject(value)) return undefined;
  const what = asTrimmedString(value.what);
  const notifyWhen = asTrimmedString(value.notifyWhen);
  return what && notifyWhen ? { what, notifyWhen } : undefined;
}

// 调度按 type 分支校验：every→interval 数字 + unit 枚举；cron→expression 非空；at→datetime 字符串/数字；
// event→channel 源 + message 事件，或 connector:mail 源（N-TRIGGER-MAIL-CREATE-ENTRY-K1 起
// 两种事件源都可从 /schedule 创建；accountId 允许为空：草稿期用户还没在卡里选，
// 选没选由共享校验器在确认按钮上把关）。其他 connector 源一律拒绝。
// 校验失败返回 undefined，由 normalizeScheduleDraft 判草案无效（与缺 action 同等处理）：
// 缺 schedule 的草案走到确认一步也会被 host 拒掉，不能出卡。
// weeks 是契约遗留单位，展示标签没有对应文案，按无效处理。
// 事件草案的两项可选限额：模型给的一句话筛选 + 每小时上限；空/非数不落键（host 缺省生效）。
function readEventLimits(value: Record<string, unknown>): { prefilter?: string; maxRunsPerHour?: number } {
  const prefilter = asTrimmedString(value.prefilter).slice(0, CRON_EVENT_TRIGGER.MAX_PREFILTER_CHARS);
  const cap = value.maxRunsPerHour;
  return {
    ...(prefilter ? { prefilter } : {}),
    ...(typeof cap === 'number' && Number.isFinite(cap)
      ? { maxRunsPerHour: Math.min(CRON_EVENT_TRIGGER.MAX_MAX_RUNS_PER_HOUR, Math.max(CRON_EVENT_TRIGGER.MIN_MAX_RUNS_PER_HOUR, Math.floor(cap))) }
      : {}),
  };
}

function readValidSchedule(value: unknown): CreateCronJobInput['schedule'] | undefined {
  if (!isPlainObject(value)) return undefined;
  switch (asTrimmedString(value.type)) {
    case 'every':
      return typeof value.interval === 'number' && Number.isFinite(value.interval)
        && EVERY_SCHEDULE_UNITS.has(value.unit as string)
        ? (value as unknown as CreateCronJobInput['schedule'])
        : undefined;
    case 'at':
      return (typeof value.datetime === 'number' && Number.isFinite(value.datetime))
        || asTrimmedString(value.datetime) !== ''
        ? (value as unknown as CreateCronJobInput['schedule'])
        : undefined;
    case 'cron': {
      const expression = asTrimmedString(value.expression);
      if (!expression) return undefined;
      const timezone = asTrimmedString(value.timezone);
      const schedule = { ...value, type: 'cron', expression } as Record<string, unknown>;
      if (timezone) schedule.timezone = timezone;
      else delete schedule.timezone;
      return schedule as unknown as CreateCronJobInput['schedule'];
    }
    case 'event': {
      const eventName = asTrimmedString(value.eventName);
      if (eventName !== 'message') return undefined;
      // accountId 恒为 string（草稿期可为空串 = 还没选，共享校验器据此禁确认）；
      // chatId 空串不落键（= 任意会话，空串下发给 host 会绑死不存在的会话）。
      const accountId = asTrimmedString(value.accountId);
      const limits = readEventLimits(value);
      if (asTrimmedString(value.source) === 'channel') {
        const chatId = asTrimmedString(value.chatId);
        return {
          type: 'event',
          source: 'channel',
          eventName: 'message',
          accountId,
          ...(chatId ? { chatId } : {}),
          ...limits,
        };
      }
      // connector:mail：mailbox 可选（缺省 INBOX，空串不落键——空 mailbox 下发给
      // host 会被当成字面量邮箱名，静默监听不存在的邮箱）。
      if (asTrimmedString(value.source) === 'connector' && asTrimmedString(value.connector) === 'mail') {
        const mailbox = asTrimmedString(value.mailbox);
        return {
          type: 'event',
          source: 'connector',
          connector: 'mail',
          eventName: 'message',
          accountId,
          ...(mailbox ? { mailbox } : {}),
          ...limits,
        };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

// action 是结构字段而非展示字段：骨架（对象 + 已知 type）或按 type 的必需字段
// （agent→prompt、shell→command）缺失 → null → scheduleDraftInvalid，不渲染卡片。
function readValidAction(value: unknown): CreateCronJobInput['action'] | null {
  if (!isPlainObject(value)) return null;
  const type = asTrimmedString(value.type);
  if (!KNOWN_ACTION_TYPES.has(type)) return null;
  if (type === 'agent' && !asTrimmedString(value.prompt)) return null;
  if (type === 'shell' && !asTrimmedString(value.command)) return null;
  return value as unknown as CreateCronJobInput['action'];
}

/** LLM 草案进确认卡前的统一规范化。展示字段非字符串一律当缺失；schedule/action 结构缺失返回 null。 */
export function normalizeScheduleDraft(raw: unknown, trackChanges?: boolean): NormalizedScheduleDraft | null {
  if (!isPlainObject(raw)) return null;
  const action = readValidAction(raw.action);
  if (!action) return null;
  const schedule = readValidSchedule(raw.schedule);
  if (!schedule) return null;
  // event 草案只支持 agent 动作（host 护栏同款）：非 agent 直接判无效，
  // 不给「看起来能确认」的假口子（模型也不该产出，双保险）。
  if (schedule.type === 'event' && asTrimmedString(action.type) !== 'agent') return null;
  // Model drafts cannot supply metadata or other fields outside the create contract.
  const input: Record<string, unknown> = { action, schedule };
  if (action.type === 'agent' && typeof trackChanges === 'boolean') {
    input.action = { ...action, context: withChangeTracking(action.context, trackChanges) };
  }
  for (const key of [
    'scheduleType', 'runsOn', 'maxRunBudget', 'maxRuns', 'enabled', 'maxRetries',
    'retryDelay', 'timeout', 'tags', 'actionMode',
  ]) {
    if (Object.hasOwn(raw, key)) input[key] = raw[key];
  }
  for (const key of ['name', 'description', 'resultChannel']) {
    const value = asTrimmedString(raw[key]);
    if (value) input[key] = value;
  }
  // event 草案的固定口径：scheduleType 标 event、钉在本机、预算预填缺省
  //（owner 裁定 10-14：0.5 可改；模型给的非法/非正值也压回缺省）。
  // groupName 是草稿级提示（供卡里按群名预选），不进 createJob 载荷。
  if (schedule.type === 'event') {
    input.scheduleType = 'event';
    input.runsOn = 'local';
    const rawBudget = raw.maxRunBudget;
    input.maxRunBudget = typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget > 0
      ? rawBudget
      : CRON_EVENT_TRIGGER.DEFAULT_RUN_BUDGET_USD;
  }
  const eventGroupName = asTrimmedString(raw.groupName);
  return {
    input: input as unknown as CreateCronJobInput,
    restatement: readRestatement(raw.restatement),
    eventGroupName: schedule.type === 'event' && eventGroupName ? eventGroupName : undefined,
  };
}

function getActionDescription(action: unknown): string {
  if (!isPlainObject(action)) return '';
  switch (asTrimmedString(action.type)) {
    case 'agent': return redactCronDisplayText(asTrimmedString(action.prompt));
    case 'shell': return redactCronDisplayText(asTrimmedString(action.command));
    case 'webhook': return [asTrimmedString(action.method), asTrimmedString(action.url)].filter(Boolean).join(' ');
    default: return '';
  }
}

/** 「什么时候」行按 UI 语言展示；cron 与任务列表共用时区后缀规则。 */
function formatScheduleWhenLabel(
  schedule: CreateCronJobInput['schedule'],
  lang: CronHumanLang,
): string {
  switch (schedule.type) {
    case 'every':
      return humanizeEverySchedule(schedule.interval, schedule.unit, lang);
    case 'at': {
      const ts = typeof schedule.datetime === 'number'
        ? schedule.datetime
        : Date.parse(String(schedule.datetime));
      return Number.isFinite(ts)
        ? formatDateTime(ts, lang)
        : languages[lang].chatIo.once;
    }
    case 'cron':
      return formatCronScheduleLabelWithZone(schedule.expression, schedule.timezone, lang);
    default:
      return '';
  }
}

function buildSourceChatRow(
  isAgentAction: boolean,
  runsOn: unknown,
  sourceSessionId: unknown,
  labels: ScheduleConfirmLabels,
  lang: CronHumanLang,
  sourceChatTitle?: string | null,
): ScheduleConfirmRow | null {
  if (!isAgentAction || runsOn === 'cloud' || !asTrimmedString(sourceSessionId) || !labels.sourceChat) {
    return null;
  }
  const defaults = languages[lang].scheduleConfirm;
  const displayName = asTrimmedString(sourceChatTitle) || labels.sourceChatCurrent || defaults.sourceChatCurrent;
  const formatValue = labels.sourceChatValue ?? defaults.sourceChatValue;
  return {
    key: 'sourceChat',
    label: labels.sourceChat,
    value: formatValue(displayName, CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES),
  };
}

export function getScheduleArtifactCadence(schedule: CreateCronJobInput['schedule']): StandingRefreshCadence | undefined {
  if (schedule.type === 'cron') {
    const fields = schedule.expression.trim().split(/\s+/);
    if (fields.length === 6) fields.shift(); // 6 段写法首段是秒，和 cronHumanize 同口径
    if (fields.length !== 5) return undefined;
    const [, hour, dayOfMonth, month, dayOfWeek] = fields;
    if (dayOfMonth !== '*' || month !== '*' || (dayOfWeek !== '*' && dayOfWeek !== '1-5')) return 'weekly';
    return /^\d+$/.test(hour) ? 'daily' : 'hourly';
  }
  if (schedule.type !== 'every') return undefined;
  const unitsPerDay = { seconds: 24 * 60 * 60, minutes: 24 * 60, hours: 24, days: 1 };
  const days = schedule.interval / unitsPerDay[schedule.unit];
  if (days < 1) return 'hourly';
  return days >= 7 ? 'weekly' : 'daily';
}

export function bindScheduleArtifact(
  input: CreateCronJobInput,
  path: string,
  instruction: string,
): CreateCronJobInput | null {
  const cadence = getScheduleArtifactCadence(input.schedule);
  if (!cadence || input.action.type !== 'agent') return null;
  const ref = { path, instruction, cadence };
  const folder = cronWriteScopeFolder({ metadata: { artifactRefresh: ref } }, undefined);
  if (!folder) return null;
  const { action, metadata, tags } = buildStandingRefreshJobInput(ref, folder);
  if (action.type !== 'agent') return null;
  return {
    ...input,
    runsOn: 'local',
    scheduleType: input.schedule.type,
    action: { ...input.action, prompt: action.prompt },
    metadata,
    tags: [...new Set([...(Array.isArray(input.tags) ? input.tags : []), ...(tags ?? [])])],
  };
}

export function buildScheduleConfirmRows(
  draft: Pick<PendingScheduleDraft, 'input' | 'restatement' | 'eventGroupName' | 'eventBindingNames'> & { sourceSessionId?: string | null },
  labels: ScheduleConfirmLabels,
  lang: CronHumanLang,
  eventLabels?: ScheduleEventConfirmLabels,
  estimateHistory?: readonly CronJobExecution[],
  sourceChatTitle?: string | null,
): readonly ScheduleConfirmRow[] {
  // 草案已经过 normalizeScheduleDraft，但这里仍按不可信输入读：任何字段非字符串都当缺失，不抛错。
  const input = draft.input as unknown as Record<string, unknown>;
  const what = asTrimmedString(draft.restatement?.what)
    || asTrimmedString(input.name)
    || getActionDescription(input.action)
    || asTrimmedString(input.description)
    || labels.fallbackWhat;
  const notifyWhen = asTrimmedString(draft.restatement?.notifyWhen) || labels.fallbackNotifyWhen;
  const result = asTrimmedString(input.resultChannel) || labels.reviewInbox;
  // 无「按配置」兜底：真实链路里无效 schedule 在 normalizeScheduleDraft 就被拒，到不了这张卡；
  // 留空串只保证纯函数直喂垃圾时不抛错（生产不可达）。
  const schedule = readValidSchedule(input.schedule);
  const when = schedule ? formatScheduleWhenLabel(schedule, lang) : '';
  // 通知判据只有 agent 动作能生效（prompt 注入 + 通知门都挂在 agent 执行链上）：
  // 非 agent 草案整行不出，不给「看起来可配置」的假口子（N-CRON-RESTATE-HUMAN-WHEN）。
  const isAgentAction = isPlainObject(input.action) && asTrimmedString(input.action.type) === 'agent';
  const sourceChatRow = buildSourceChatRow(isAgentAction, input.runsOn, draft.sourceSessionId, labels, lang, sourceChatTitle);

  // event 草案没有「什么时候」：换成「监听哪个群/邮箱」+「单次预算」两行（值随卡内编辑走），
  // 交互本体（账号/群或账号/邮箱选择、预算输入）由 CronEventScheduleFields /
  // CronMailEventFields 渲染，行值只做当前状态陈述。
  if (schedule?.type === 'event' && schedule.source === 'connector') {
    const accountId = asTrimmedString(schedule.accountId);
    const mailbox = mailboxDisplayName(asTrimmedString(schedule.mailbox) || CRON_EVENT_TRIGGER.DEFAULT_MAILBOX, lang);
    const mailValue = accountId
      ? `${eventLabels?.mailTrigger || ''} · ${accountId} · ${mailbox}`
      : (eventLabels?.mailFallback || '');
    const budget = input.maxRunBudget;
    return [
      { key: 'what', label: labels.what, value: what },
      { key: 'mail', label: eventLabels?.mail ?? '', value: mailValue },
      ...(isAgentAction ? [{ key: 'notifyWhen' as const, label: labels.notifyWhen, value: notifyWhen }] : []),
      ...(sourceChatRow ? [sourceChatRow] : []),
      { key: 'budget', label: eventLabels?.budget ?? '', value: typeof budget === 'number' ? String(budget) : '' },
      { key: 'result', label: labels.result, value: result },
    ];
  }

  if (schedule?.type === 'event' && schedule.source === 'channel') {
    const accountId = asTrimmedString(schedule.accountId);
    const chatId = asTrimmedString(schedule.chatId);
    // 行值随当前绑定走（rework r1 Important 3）：账号/群一旦在卡内选定，行值就陈述
    // 实际绑定（选择回调带上来的目录显示名，缺了回落 id），不再引用草案级
    // eventGroupName 快照——用户改选其他群或改回「任意会话」后，摘要行不能还写着
    // 原话群名。原话提示只在还没选账号（无绑定可陈述）时兜底。
    const accountName = asTrimmedString(draft.eventBindingNames?.accountName);
    const chatName = asTrimmedString(draft.eventBindingNames?.chatName);
    const groupValue = accountId
      ? (chatId
        ? (chatName || chatId)
        : `${accountName || accountId} · ${eventLabels?.groupAnyChat || ''}`)
      : (draft.eventGroupName || eventLabels?.groupFallback || '');
    const budget = input.maxRunBudget;
    return [
      { key: 'what', label: labels.what, value: what },
      { key: 'group', label: eventLabels?.group ?? '', value: groupValue },
      ...(isAgentAction ? [{ key: 'notifyWhen' as const, label: labels.notifyWhen, value: notifyWhen }] : []),
      ...(sourceChatRow ? [sourceChatRow] : []),
      { key: 'budget', label: eventLabels?.budget ?? '', value: typeof budget === 'number' ? String(budget) : '' },
      { key: 'result', label: labels.result, value: result },
    ];
  }

  const actionType = draft.input.action?.type;
  const estimate = estimateHistory && schedule && actionType
    ? estimateScheduleRuns(schedule, draft.input.runsOn, actionType, estimateHistory)
    : undefined;
  const rows: ScheduleConfirmRow[] = [
    { key: 'what', label: labels.what, value: what },
    { key: 'when', label: labels.when, value: when },
  ];
  const artifactPath = getArtifactRefreshMetadata(draft.input.metadata)?.path;
  if (artifactPath && labels.targetArtifact) {
    rows.splice(1, 0, { key: 'targetArtifact', label: labels.targetArtifact, value: toDisplayPath(artifactPath) });
  }
  if (estimate) {
    const copy = languages[lang].cronScheduleEstimate;
    const cadence = formatScheduleRunCount(copy, estimate);
    const { cost } = estimate;
    const costText = {
      usd: cost.kind === 'usd' ? copy.usd(formatRunCostUsd(cost.perDayUsd)) : '',
      'flat-fee': copy.flatFee,
      unknown: copy.unknown,
      none: '',
    }[cost.kind];
    rows.push({
      key: 'estimate',
      label: copy.label,
      value: costText ? `${cadence} · ${costText}` : cadence,
      hint: estimate.highlight
        ? (cost.kind === 'none' ? copy.frequentWithoutModel : copy.frequent)
        : undefined,
    });
  }
  if (isAgentAction) rows.push({ key: 'notifyWhen', label: labels.notifyWhen, value: notifyWhen });
  if (sourceChatRow) rows.push(sourceChatRow);
  rows.push({ key: 'result', label: labels.result, value: result });
  return rows;
}
