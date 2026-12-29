import { getCronTemplateRestateSummary } from './cronTemplateSummary';
import { hideReceiptUrgency } from '@shared/cronReceiptPresentation';
import { CRON_WORKING_DIRECTORY_METADATA_KEY, cronSourceSessionIdFromDefinition, cronWorkingDirectoryFromMetadata } from '@shared/cronWriteScope';
import { normalizePersonalSkillIds } from '@shared/cronPersonalSkills';
import {
  MAILBOX_DIGEST_ERRORS,
  normalizeMailboxDigestEmail,
  normalizeMailboxDigestSubjectPrefix,
  normalizeMailboxDigestSubscription,
} from '@shared/mailboxDigest';
import type {
  AgentAction,
  CronJobDefinition,
  CronJobExecution,
  CronJobStatus,
  EventConnectorMailScheduleConfig,
  EventWebhookScheduleConfig,
  EveryScheduleConfig,
  IpcAction,
  ShellAction,
  ToolAction,
  WebhookAction,
} from '@shared/contract';
import { validateEventScheduleConstraints } from '@shared/cronEventValidation';
import { isCronPermissionDeniedMarker, isUserOnlyCronDenial } from '@shared/cronPermissionDenied';
import { hasCronRunResult, isIncompleteCronResult } from '@shared/cronRunDigest';
import { CRON_AGENT_TYPES, CRON_EVENT_TRIGGER } from '@shared/constants';
import { formatCronExpressionLabel, humanizeEverySchedule, type CronHumanLang } from '@shared/cronHumanize';
import { redactCommandKeywordSecrets, redactCredentialText } from '@shared/security/secretPatterns';
import { cronEditorChromeZh } from '../../../i18n/cronEditorChrome';
import { getCronScheduleCopy } from '../../../i18n/cronScheduleCopy';
import { presentMorningTriageReadOnly } from '../../../i18n/morningTriageReadOnly';
import { formatDateTime } from '../../../utils/formatDateTime';
import { mailboxDisplayName } from '../../../utils/mailboxDisplayName';
import { readWakeSkipFromResult } from '@shared/cronRunLedger';
import { getBuiltinJobDisplay, roleWakeActionLabel } from './builtinJobDisplay';

export interface CronJobDraft {
  runsOn: CronJobDefinition['runsOn'];
  resultChannel: string;
  name: string;
  description: string;
  enabled: boolean;
  tagsText: string;
  maxRetries: string;
  retryDelay: string;
  timeout: string;
  maxRunBudget: string;
  maxRuns: string;
  /**
   * 调度类型。'event' = 通道消息（群监听）；'event-mail' = 新邮件（connector:mail）；
   * 'event-webhook' = 已落库的 webhook 任务（编辑回写，创建菜单不提供这一项）——
   * draft 级的事件源分型，保存时统一落 scheduleType 'event' + schedule.source 区分
   * （buildCronJobInput 负责映射，round-trip：buildDraftFromJob 按 schedule.source 还原）。
   */
  scheduleType: 'at' | 'every' | 'cron' | 'event' | 'event-mail' | 'event-webhook';
  atDatetime: string;
  everyInterval: string;
  everyUnit: EveryScheduleConfig['unit'];
  everyStartAt: string;
  everyEndAt: string;
  cronExpression: string;
  cronTimezone: string;
  /** event 调度：触发账号（ChannelManager 已连接账号的 id）。 */
  eventAccountId: string;
  /** event 调度：限定群/会话 id；空串 = 该账号任意会话。 */
  eventChatId: string;
  /**
   * 'event-mail' 调度：绑定的 Mail 账号名（mail connector 的账号名，非通道账号 id）。
   */
  eventMailAccountId: string;
  /** 事件调度（三种来源共用）：只处理符合这句话的消息；空串 = 不筛。 */
  eventPrefilter: string;
  /** 事件调度（三种来源共用）：每小时最多运行次数；空串 = 缺省值（不落键）。 */
  eventMaxRunsPerHour: string;
  /**
   * 'event-mail' 调度：监听邮箱名；空串 = 缺省 INBOX（保存时不落 mailbox 键）。
   */
  eventMailMailbox: string;
  /**
   * 'event-mail' 调度：编辑/复制 mail 任务时由 buildDraftFromJob 带出的原绑定整份。
   * 账号/邮箱现在可在编辑器里改绑（N-TRIGGER-MAIL-CREATE-ENTRY-K1），这份原绑定
   * 只用于 round-trip 保存表单里没有的可选窗口字段（pollIntervalSec/batchWindowSec/
   * minRunIntervalSec），防止一次「无操作编辑」把它们清回默认。
   */
  eventMailSource?: EventConnectorMailScheduleConfig;
  /**
   * 'event-webhook' 调度：编辑已有 webhook 任务时由 buildDraftFromJob 带出的原绑定。
   * 编辑器没有 webhook 表单；只要调度类型还是 event-webhook，保存就整份回写
   * （含窗口字段），通道账号字段不参与。用户改成别的调度类型后这份原绑定不再回建，
   * host 在调度离开 webhook 时摘掉云端 hook。
   */
  eventWebhookSource?: EventWebhookScheduleConfig;
  /**
   * 编辑任务时由 buildDraftFromJob 带出的原 metadata 整份。编辑器没有 metadata 表单，
   * 但 host updateJob 对 metadata 是顶层整体替换——不带原值回写，一次「无操作编辑」
   * 就会把 metadata.artifactRefresh 等结构化载荷清空（常设刷新任务随即停止留版，
   * N-ARTIFACT-STANDING-REFRESH-REALRUN 真跑实测）。复制分支显式置 undefined：副本是
   * 新任务，不继承指向原文件路径的刷新绑定。
   */
  metadata?: Record<string, unknown>;
  actionType: 'shell' | 'tool' | 'agent' | 'webhook' | 'ipc';
  shellCommand: string;
  shellCwd: string;
  shellUsePty: boolean;
  toolName: string;
  toolParametersText: string;
  agentType: string;
  agentPrompt: string;
  /** Stored text when the editor presents an updated template sentence. Never sent as draft metadata. */
  originalAgentPrompt?: string;
  agentContextText: string;
  agentRoleId?: string;
  agentLibraryProjectId?: string;
  /** agent 动作：用户自定义 must_today 判据（N-CRON-MORNING-TRIAGE-URGENCY-RULE）。 */
  agentUrgencyCriteria?: string;
  agentAllowedPersonalSkillIds?: string[];
  mailboxDigestEnabled?: boolean;
  mailboxDigestAccountId?: string;
  mailboxDigestSender?: string;
  mailboxDigestSubjectPrefix?: string;
  webhookUrl: string;
  webhookMethod: WebhookAction['method'];
  webhookHeadersText: string;
  webhookBodyText: string;
  ipcChannel: string;
  ipcPayloadText: string;
}

export function createDefaultCronJobDraft(): CronJobDraft {
  return {
    runsOn: 'local',
    resultChannel: '',
    name: '',
    description: '',
    enabled: true,
    tagsText: '',
    maxRetries: '0',
    retryDelay: '',
    timeout: '',
    maxRunBudget: '',
    maxRuns: '',
    scheduleType: 'every',
    atDatetime: '',
    everyInterval: '1',
    everyUnit: 'hours',
    everyStartAt: '',
    everyEndAt: '',
    cronExpression: '0 * * * *',
    cronTimezone: '',
    eventAccountId: '',
    eventChatId: '',
    eventMailAccountId: '',
    eventMailMailbox: '',
    eventPrefilter: '',
    eventMaxRunsPerHour: '',
    actionType: 'shell',
    shellCommand: '',
    shellCwd: '',
    shellUsePty: false,
    toolName: '',
    toolParametersText: '{}',
    agentType: 'default',
    agentPrompt: '',
    agentContextText: '{}',
    agentRoleId: '',
    agentLibraryProjectId: '',
    agentUrgencyCriteria: '',
    agentAllowedPersonalSkillIds: [],
    mailboxDigestEnabled: false,
    mailboxDigestAccountId: '',
    mailboxDigestSender: '',
    mailboxDigestSubjectPrefix: '',
    webhookUrl: '',
    webhookMethod: 'POST',
    webhookHeadersText: '{}',
    webhookBodyText: '{}',
    ipcChannel: '',
    ipcPayloadText: '{}',
  };
}

function toInputDateTime(value?: string | number): string {
  if (value == null) return '';
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const tzOffset = date.getTimezoneOffset();
  const localDate = new Date(date.getTime() - tzOffset * 60 * 1000);
  return localDate.toISOString().slice(0, 16);
}

function stringifyJson(value: unknown): string {
  if (value == null) return '{}';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '{}';
  }
}

export function buildDraftFromJob(job: CronJobDefinition): CronJobDraft {
  const draft = createDefaultCronJobDraft();
  draft.runsOn = job.runsOn;
  draft.resultChannel = job.resultChannel || '';
  draft.name = job.name;
  draft.description = job.description || '';
  draft.enabled = job.enabled;
  draft.tagsText = job.tags?.join(', ') || '';
  draft.maxRetries = job.maxRetries != null ? String(job.maxRetries) : '0';
  draft.retryDelay = job.retryDelay != null ? String(job.retryDelay) : '';
  draft.timeout = job.timeout != null ? String(job.timeout) : '';
  draft.maxRunBudget = job.maxRunBudget != null ? String(job.maxRunBudget) : '';
  draft.maxRuns = job.maxRuns != null ? String(job.maxRuns) : '';
  draft.scheduleType = job.scheduleType;
  // 编辑器没有 metadata 表单：原 metadata 整份带上，保存时经 buildCronJobInput 原样回写。
  if (job.metadata) draft.metadata = job.metadata;

  if (job.schedule.type === 'at') {
    draft.atDatetime = toInputDateTime(job.schedule.datetime);
  } else if (job.schedule.type === 'every') {
    draft.everyInterval = String(job.schedule.interval);
    draft.everyUnit = job.schedule.unit;
    draft.everyStartAt = toInputDateTime(job.schedule.startAt);
    draft.everyEndAt = toInputDateTime(job.schedule.endAt);
  } else if (job.schedule.type === 'cron') {
    draft.cronExpression = job.schedule.expression;
    draft.cronTimezone = job.schedule.timezone || '';
  } else if (job.schedule.type === 'event') {
    // 通道源回填通道字段；connector:mail 源回填 mail 字段（scheduleType 分型为
    // 'event-mail'，编辑器据此渲染账号/邮箱下拉）。原 mail 绑定整份挂在 eventMailSource
    // 上，保存时仅覆盖 accountId/mailbox，可选窗口字段原样保留（round-trip）。
    // webhook 源没有账号表单：分型为 'event-webhook' 并带出原绑定。若落进通用 'event'
    // 分支，保存会当成 channel（没账号存不了；补上账号则 source 被改写、窗口被清掉）。
    draft.eventPrefilter = job.schedule.prefilter ?? '';
    draft.eventMaxRunsPerHour = job.schedule.maxRunsPerHour !== undefined ? String(job.schedule.maxRunsPerHour) : '';
    if (job.schedule.source === 'channel') {
      draft.eventAccountId = job.schedule.accountId;
      draft.eventChatId = job.schedule.chatId || '';
    } else if (job.schedule.source === 'connector') {
      draft.scheduleType = 'event-mail';
      draft.eventMailAccountId = job.schedule.accountId;
      draft.eventMailMailbox = job.schedule.mailbox || '';
      draft.eventMailSource = job.schedule;
    } else if (job.schedule.source === 'webhook') {
      draft.scheduleType = 'event-webhook';
      draft.eventWebhookSource = job.schedule;
    }
  }

  switch (job.action.type) {
    case 'shell': {
      const action = job.action as ShellAction;
      draft.actionType = 'shell';
      draft.shellCommand = action.command;
      draft.shellCwd = action.cwd || '';
      draft.shellUsePty = !!action.usePty;
      break;
    }
    case 'tool': {
      const action = job.action as ToolAction;
      draft.actionType = 'tool';
      draft.toolName = action.toolName;
      draft.toolParametersText = stringifyJson(action.parameters);
      break;
    }
    case 'agent': {
      const action = job.action as AgentAction;
      draft.actionType = 'agent';
      draft.agentType = action.agentType;
      draft.agentPrompt = presentMorningTriageReadOnly(action.prompt);
      if (draft.agentPrompt !== action.prompt) draft.originalAgentPrompt = action.prompt;
      draft.agentContextText = stringifyJson(action.context);
      draft.agentRoleId = action.roleId ?? '';
      draft.agentLibraryProjectId = action.libraryProjectId ?? '';
      draft.agentUrgencyCriteria = action.urgencyCriteria ?? '';
      draft.agentAllowedPersonalSkillIds = normalizePersonalSkillIds(action.allowedPersonalSkillIds) ?? [];
      const digest = normalizeMailboxDigestSubscription(action.mailboxDigest);
      draft.mailboxDigestEnabled = Boolean(digest?.enabled);
      draft.mailboxDigestAccountId = digest?.accountId ?? '';
      draft.mailboxDigestSender = digest?.senderAddress ?? '';
      draft.mailboxDigestSubjectPrefix = digest?.subjectPrefix ?? '';
      break;
    }
    case 'webhook': {
      const action = job.action as WebhookAction;
      draft.actionType = 'webhook';
      draft.webhookUrl = action.url;
      draft.webhookMethod = action.method;
      draft.webhookHeadersText = stringifyJson(action.headers);
      draft.webhookBodyText = stringifyJson(action.body);
      break;
    }
    case 'ipc': {
      const action = job.action as IpcAction;
      draft.actionType = 'ipc';
      draft.ipcChannel = action.channel;
      draft.ipcPayloadText = stringifyJson(action.payload);
      break;
    }
  }

  return draft;
}

function parseOptionalNumber(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid number: ${value}`);
  }
  return parsed;
}

function parseJsonValue(value: string, fieldName: string): Record<string, unknown> | unknown {
  if (!value.trim()) return {};
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${fieldName} must be valid JSON`);
  }
}

/** 保存前规整 metadata.workingDirectory：去首尾空白，空白串视为没选（删键）。 */
function normalizeWorkingDirectory(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const raw = metadata?.workingDirectory;
  if (!metadata || typeof raw !== 'string') return metadata;
  const { workingDirectory: _raw, ...rest } = metadata;
  const trimmed = raw.trim();
  return trimmed ? { ...rest, workingDirectory: trimmed } : rest;
}

/** 本机文件夹路径在云端没有意义：云端任务不落 workingDirectory。 */
function metadataForRunsOn(
  metadata: Record<string, unknown> | undefined,
  runsOn: CronJobDraft['runsOn'],
): Record<string, unknown> | undefined {
  if (!metadata || runsOn === 'local' || !(CRON_WORKING_DIRECTORY_METADATA_KEY in metadata)) return metadata;
  const { [CRON_WORKING_DIRECTORY_METADATA_KEY]: _folder, ...rest } = metadata;
  return rest;
}

/**
 * 复制任务时只带走工作文件夹，其余 metadata 不继承。文件夹取原任务实际用的那个：
 * metadata.workingDirectory（绝对路径）优先，否则来源会话的工作目录（同样要求绝对路径）。
 * 写进副本自己的 metadata，副本不再依赖来源会话是否还在。
 */
export function copiedWorkingDirectoryMetadata(
  source: Pick<CronJobDefinition, 'metadata' | 'action'>,
  sessions: ReadonlyArray<{ id: string; workingDirectory?: string | null }>,
): Record<string, unknown> | undefined {
  const sourceSessionId = cronSourceSessionIdFromDefinition(source);
  const sessionFolder = sourceSessionId ? sessions.find((session) => session.id === sourceSessionId)?.workingDirectory : undefined;
  const folder = cronWorkingDirectoryFromMetadata(source.metadata)
    ?? cronWorkingDirectoryFromMetadata({ [CRON_WORKING_DIRECTORY_METADATA_KEY]: sessionFolder });
  return folder ? { [CRON_WORKING_DIRECTORY_METADATA_KEY]: folder } : undefined;
}

/** 事件调度共用的两项限额：空值不落键（host 归一落缺省）；mail/webhook 的原绑定值被表单值覆盖。 */
function eventLimitsFromDraft(draft: CronJobDraft): { prefilter?: string; maxRunsPerHour?: number } {
  const prefilter = draft.eventPrefilter.trim();
  const cap = Number(draft.eventMaxRunsPerHour);
  return {
    ...(prefilter ? { prefilter } : {}),
    ...(draft.eventMaxRunsPerHour.trim() && Number.isFinite(cap) ? { maxRunsPerHour: cap } : {}),
  };
}

export function buildCronJobInput(
  draft: CronJobDraft,
  validation = cronEditorChromeZh.editorChrome.validation,
  /** 编辑已有任务：位置只读，不能擅自删掉它已存的文件夹。 */
  isEditing = false,
): Omit<CronJobDefinition, 'id' | 'createdAt' | 'updatedAt'> {
  if (!draft.name.trim()) {
    throw new Error(validation.nameRequired);
  }

  const common = {
    runsOn: draft.runsOn,
    resultChannel: draft.resultChannel.trim() || undefined,
    name: draft.name.trim(),
    description: draft.description.trim() || undefined,
    enabled: draft.enabled,
    maxRetries: parseOptionalNumber(draft.maxRetries) ?? 0,
    retryDelay: parseOptionalNumber(draft.retryDelay),
    // Explicit null survives JSON transport so clearing overrides the previous value.
    timeout: parseOptionalNumber(draft.timeout) ?? null,
    // 清空/不支持的额度字段必须送 null 而不是 undefined：HTTP 传输 JSON.stringify 会丢
    // undefined 键，而 host updateJob 是 {...existing, ...updates} 合并——缺键=保留旧值，
    // 「清空上限」会静默不生效，编辑带 maxRuns 的任务上云端也会把旧值继承回去
    // （PR#2208 ai-review R4 Important）。云端不支持次数上限（R2）：一律送 null 丢弃。
    maxRunBudget: parseOptionalNumber(draft.maxRunBudget) ?? null,
    maxRuns: draft.runsOn === 'cloud' ? null : parseOptionalNumber(draft.maxRuns) ?? null,
    tags: draft.tagsText
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    // 原样回写编辑前的 metadata（编辑器无 metadata 表单）；新建任务没有底稿 → 空。
    metadata: metadataForRunsOn(normalizeWorkingDirectory(draft.metadata), isEditing ? 'local' : draft.runsOn) ?? {},
  };
  if (common.maxRunBudget != null && (!Number.isFinite(common.maxRunBudget) || common.maxRunBudget < 0)) {
    throw new Error(validation.budgetInvalid);
  }
  if (common.maxRuns != null && (!Number.isInteger(common.maxRuns) || common.maxRuns < 1)) {
    throw new Error(validation.runsInvalid);
  }

  let schedule: CronJobDefinition['schedule'];
  if (draft.scheduleType === 'at') {
    if (!draft.atDatetime) {
      throw new Error(validation.timeRequired);
    }
    schedule = {
      type: 'at',
      datetime: new Date(draft.atDatetime).toISOString(),
    };
  } else if (draft.scheduleType === 'every') {
    const interval = parseOptionalNumber(draft.everyInterval);
    if (!interval || interval <= 0) {
      throw new Error(validation.intervalInvalid);
    }
    if ((draft.everyUnit as string) === 'weeks') {
      throw new Error(validation.weeksUnsupported);
    }
    schedule = {
      type: 'every',
      interval,
      unit: draft.everyUnit,
      startAt: draft.everyStartAt ? new Date(draft.everyStartAt).toISOString() : undefined,
      endAt: draft.everyEndAt ? new Date(draft.everyEndAt).toISOString() : undefined,
    };
  } else if (draft.scheduleType === 'cron') {
    if (!draft.cronExpression.trim()) {
      throw new Error(validation.cronRequired);
    }
    schedule = {
      type: 'cron',
      expression: draft.cronExpression.trim(),
      timezone: draft.cronTimezone.trim() || undefined,
    };
  } else if (draft.scheduleType === 'event-mail') {
    // 'event-mail'（connector:mail，N-TRIGGER-MAIL-CREATE-ENTRY-K1）：账号/邮箱来自
    // 编辑器下拉；eventMailSource（编辑/复制时带出的原绑定）只保留表单里没有的
    // 可选窗口字段，accountId/mailbox 一律以表单为准——改绑生效，窗口不清回默认。
    // mailbox 空 = 缺省 INBOX：不落键（host 归一），且要把原绑定带过来的 mailbox 摘掉。
    const mailbox = draft.eventMailMailbox.trim();
    schedule = {
      ...draft.eventMailSource,
      type: 'event',
      source: 'connector',
      connector: 'mail',
      eventName: 'message',
      accountId: draft.eventMailAccountId.trim(),
      ...(mailbox ? { mailbox } : {}),
    };
    if (!mailbox) delete schedule.mailbox;
    // 原绑定里的限额不能在用户清空表单后残留。
    delete schedule.prefilter;
    delete schedule.maxRunsPerHour;
    Object.assign(schedule, eventLimitsFromDraft(draft));
  } else if (draft.scheduleType === 'event-webhook') {
    // 已落库的 webhook 任务：整份回写原绑定（含窗口）。通道账号字段不参与——
    // 补选账号不能把 source 改成 channel。改成别的调度类型则走对应分支，原绑定作废。
    const source = draft.eventWebhookSource;
    schedule = {
      type: 'event',
      source: 'webhook',
      eventName: 'message',
      ...(source?.batchWindowSec !== undefined ? { batchWindowSec: source.batchWindowSec } : {}),
      ...(source?.minRunIntervalSec !== undefined ? { minRunIntervalSec: source.minRunIntervalSec } : {}),
      ...eventLimitsFromDraft(draft),
    };
  } else {
    // 'event'（通道源）：显式 (accountId, chatId) 绑定即群监听，chatId 缺省 = 该账号
    // 任意会话。两个可选窗口（batchWindowSec/minRunIntervalSec）不设值，host
    // normalize 落默认。
    schedule = {
      type: 'event',
      source: 'channel',
      accountId: draft.eventAccountId.trim(),
      eventName: 'message',
      ...(draft.eventChatId.trim() ? { chatId: draft.eventChatId.trim() } : {}),
      ...eventLimitsFromDraft(draft),
    };
  }

  let action: CronJobDefinition['action'];
  if (draft.actionType === 'shell') {
    if (!draft.shellCommand.trim()) {
      throw new Error(validation.shellRequired);
    }
    action = {
      type: 'shell',
      command: draft.shellCommand.trim(),
      cwd: draft.shellCwd.trim() || undefined,
      usePty: draft.shellUsePty,
    };
  } else if (draft.actionType === 'tool') {
    if (!draft.toolName.trim()) {
      throw new Error(validation.toolRequired);
    }
    action = {
      type: 'tool',
      toolName: draft.toolName.trim(),
      parameters: parseJsonValue(draft.toolParametersText, validation.toolParameters) as Record<string, unknown>,
    };
  } else if (draft.actionType === 'agent') {
    if (!draft.agentType.trim()) {
      throw new Error(validation.agentTypeRequired);
    }
    if (!(CRON_AGENT_TYPES as readonly string[]).includes(draft.agentType.trim())) {
      const allowedTypes = CRON_AGENT_TYPES
        .map((type) => validation.agentTypeNames[type])
        .join(validation.agentTypeSeparator);
      throw new Error(validation.agentTypeUnknown
        .replace('{type}', draft.agentType.trim())
        .replace('{types}', allowedTypes));
    }
    if (!draft.agentPrompt.trim()) {
      throw new Error(validation.promptRequired);
    }
    let mailboxDigest: AgentAction['mailboxDigest'];
    if (draft.runsOn !== 'cloud' && draft.mailboxDigestEnabled) {
      const accountId = normalizeMailboxDigestEmail(draft.mailboxDigestAccountId ?? '');
      if (!accountId) throw new Error(MAILBOX_DIGEST_ERRORS.NOT_CONNECTED);
      const senderAddress = normalizeMailboxDigestEmail(draft.mailboxDigestSender ?? '');
      if (!senderAddress) throw new Error(MAILBOX_DIGEST_ERRORS.INVALID_SENDER);
      const subjectPrefix = normalizeMailboxDigestSubjectPrefix(draft.mailboxDigestSubjectPrefix ?? '');
      if (!subjectPrefix) throw new Error(MAILBOX_DIGEST_ERRORS.INVALID_PREFIX);
      mailboxDigest = { enabled: true, accountId, senderAddress, subjectPrefix };
    }
    action = {
      type: 'agent',
      agentType: draft.agentType.trim(),
      // Keep the stored approval fingerprint when only other fields were edited.
      prompt: isEditing && draft.originalAgentPrompt !== undefined
        && draft.agentPrompt === presentMorningTriageReadOnly(draft.originalAgentPrompt)
        ? draft.originalAgentPrompt : draft.agentPrompt.trim(),
      context: parseJsonValue(draft.agentContextText, 'Agent context') as Record<string, unknown>,
      roleId: draft.agentRoleId?.trim() || undefined,
      libraryProjectId: draft.agentLibraryProjectId?.trim() || undefined,
      urgencyCriteria: draft.agentUrgencyCriteria?.trim() || undefined,
      allowedPersonalSkillIds: normalizePersonalSkillIds(draft.agentAllowedPersonalSkillIds),
      ...(mailboxDigest ? { mailboxDigest } : {}),
    };
  } else if (draft.actionType === 'webhook') {
    if (!draft.webhookUrl.trim()) {
      throw new Error(validation.webhookRequired);
    }
    action = {
      type: 'webhook',
      url: draft.webhookUrl.trim(),
      method: draft.webhookMethod,
      headers: parseJsonValue(draft.webhookHeadersText, 'Webhook headers') as Record<string, string>,
      body: parseJsonValue(draft.webhookBodyText, 'Webhook body'),
    };
  } else {
    if (!draft.ipcChannel.trim()) {
      throw new Error(validation.ipcRequired);
    }
    action = {
      type: 'ipc',
      channel: draft.ipcChannel.trim(),
      payload: parseJsonValue(draft.ipcPayloadText, 'IPC payload'),
    };
  }

  // event 任务与 host createJob 用同一份护栏与同一份文案（shared/cronEventValidation）：
  // 编辑器在提交前已按 reason 映射本地化提示拦过一次，这里是兜底（模板流/直接调用方），
  // 抛出的仍是 shared 校验器的原文。
  if (schedule.type === 'event') {
    const violation = validateEventScheduleConstraints({
      schedule,
      runsOn: common.runsOn,
      action,
      maxRunBudget: common.maxRunBudget,
    });
    if (violation !== null) throw new Error(violation.message);
  }

  return {
    ...common,
    // draft 级 'event-mail' 在契约里就是 'event'（源差异在 schedule.source）。
    scheduleType: draft.scheduleType === 'event-mail' || draft.scheduleType === 'event-webhook'
      ? 'event'
      : draft.scheduleType,
    schedule,
    action,
  };
}

// 详情页时间统一走 utils/formatDateTime（FB-567/FB-570；N-CRON-DETAIL-TIME-FORMAT-MIXED-FU1
// 迁出供全 renderer 复用）。运行列表仍用 formatRunListTime（月/日短格式，避免撑出容器）。

/** Run table: MM/DD HH:mm in the current local year; YYYY/MM/DD HH:mm otherwise. */
export function formatRunListTime(value: string | number | undefined, lang: CronHumanLang): string {
  if (value == null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const full = formatDateTime(date, lang);
  return date.getFullYear() === new Date().getFullYear() ? full.slice(5) : full;
}

/**
 * 运行耗时的人话显示：<1s / N 秒 / X 分 Y 秒 / X 小时 Y 分 / X 天 Y 小时，末尾为 0 的部分省略。
 * 先取整到秒再按余数拆分，59.9s 才会正确进位成 1 分。
 */
export function formatDuration(ms: number | null | undefined, lang: CronHumanLang): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const zh = lang === 'zh';
  if (ms === 0) return '0s';
  if (ms < 1000) return '<1s';
  const total = Math.round(ms / 1000);
  const units = getCronScheduleCopy(lang).durationUnits;
  const sizes = [86400, 3600, 60, 1];
  const start = sizes.findIndex((size) => total >= size);
  const major = Math.floor(total / sizes[start]);
  const minor = start + 1 < sizes.length ? Math.floor((total % sizes[start]) / sizes[start + 1]) : 0;
  const part = (value: number, unit: string) => (zh ? `${value} ${unit}` : `${value}${unit}`);
  const text = [part(major, units[start])];
  if (minor > 0) text.push(part(minor, units[start + 1]));
  return text.join(' ');
}

/**
 * 单次运行/每日小计的美元显示（保留 4 位小数）。无模型调用与云端运行都是 dash；
 * 包月运行（无美元读数）传入 flatFeeLabel 显示「不按美元计费」，不编造美元数。
 */
export function formatRunCostUsd(value?: number, runsOn?: 'local' | 'cloud', flatFeeLabel?: string): string {
  if (runsOn === 'cloud') return '—';
  if (value == null || !Number.isFinite(value)) return flatFeeLabel ?? '—';
  return `$${value.toFixed(4)}`;
}

/** event 摘要的显示名（来自通道目录）：有名字用名字，缺了回落 id。 */
export interface EventScheduleDisplayNames {
  accountName?: string;
  chatName?: string;
}

export function formatScheduleSummary(
  job: CronJobDefinition,
  lang: CronHumanLang,
  eventNames?: EventScheduleDisplayNames,
): string {
  const copy = getCronScheduleCopy(lang).scheduleSummary;
  switch (job.schedule.type) {
    case 'at':
      return copy.oneTime(formatDateTime(job.schedule.datetime, lang));
    case 'every': {
      if ((job.schedule.unit as string) === 'weeks') {
        return copy.unsupportedWeeks(job.schedule.interval);
      }
      return humanizeEverySchedule(job.schedule.interval, job.schedule.unit, lang);
    }
    case 'cron': {
      return formatCronExpressionLabel(job.schedule.expression, job.schedule.timezone, lang);
    }
    case 'event': {
      // webhook 源：绑定是 hook URL，没有账号/会话维度可陈述。
      if (job.schedule.source === 'webhook') {
        return copy.webhookDelivery;
      }
      // connector 源（mail）：账号是 Mail 账号名、绑定粒度是邮箱，不查通道目录。
      if (job.schedule.source === 'connector') {
        const mailbox = mailboxDisplayName(job.schedule.mailbox ?? CRON_EVENT_TRIGGER.DEFAULT_MAILBOX, lang);
        return `${copy.mailMessage} · ${job.schedule.accountId} · ${mailbox}`;
      }
      // 显示名优先（通道目录里的账号名/群名），目录没有或还没加载完才回落 id；
      // chatId 缺省 = 该账号任意会话。
      const accountDisplay = eventNames?.accountName || job.schedule.accountId;
      const chatDisplay = job.schedule.chatId
        ? (eventNames?.chatName || job.schedule.chatId)
        : copy.anyChat;
      return `${copy.channelMessage} · ${accountDisplay} · ${chatDisplay}`;
    }
    default:
      return job.scheduleType;
  }
}

export function formatActionSummary(job: CronJobDefinition, lang: CronHumanLang): string {
  const builtin = getBuiltinJobDisplay(job, lang);
  if (builtin) return builtin.actionLabel;
  switch (job.action.type) {
    case 'shell':
      return redactCronDisplayText(job.action.command);
    case 'tool':
      return `${job.action.toolName}()`;
    case 'agent':
      // agentType 是自由文本标签（'default' / 'heartbeat'），不是注册表键，执行链只用 roleId+prompt。
      // 直接显示它等于往列表里种一行 "default agent" 这种没信息量的开发者字串。
      return getCronTemplateRestateSummary(job.action, lang) ?? redactCronDisplayText(job.action.prompt);
    case 'webhook':
      return `${job.action.method} ${job.action.url}`;
    case 'ipc':
      return job.action.channel;
    case 'demonstration': return redactCronDisplayText(job.name);
    case 'role-wake':
      return roleWakeActionLabel(lang);
    default:
      return (job.action as { type: string }).type;
  }
}

/** Renderer-only cleanup for user-visible automation text; stored actions stay byte-identical. */
export function redactCronDisplayText(value: string): string {
  return redactCommandKeywordSecrets(
    redactCredentialText(presentMorningTriageReadOnly(value), { redacted: '***REDACTED***' }),
    { redacted: '***REDACTED***' },
  );
}

function getExecutionStatusClassName(status: Exclude<CronJobStatus, 'incomplete'>): string {
  switch (status) {
    case 'completed':
      return 'text-badge-success bg-emerald-500/10';
    case 'running':
      return 'text-badge-info bg-blue-500/10';
    case 'failed':
      return 'text-badge-danger bg-red-500/10';
    case 'cancelled':
      return 'text-zinc-300 bg-zinc-500/10';
    case 'paused':
      return 'text-badge-warning bg-yellow-500/10';
    case 'interrupted':
      return 'text-badge-warning bg-orange-500/10';
    default:
      return 'text-zinc-300 bg-zinc-500/10';
  }
}

// Preserve the denial reason and retry action even when the agent reports not_done.
export function isPermissionDeniedExecution(
  execution: Pick<CronJobExecution, 'status' | 'result'>,
): boolean {
  const result = execution.result;
  return hasCronRunResult(execution.status)
    && typeof result === 'object' && result !== null
    && isCronPermissionDeniedMarker((result as { permissionDenied?: unknown }).permissionDenied);
}

function resultFieldForDisplay(key: string, value: unknown): unknown {
  return typeof value === 'string' && (key === 'summary' || key === 'fullSummary' || key === 'alertReason')
    ? hideReceiptUrgency(value)
    : value;
}

export function prettyJson(value: unknown, mode: 'folded' | 'display' = 'display'): string {
  if (value == null) return '—';
  if (typeof value === 'string') return value;
  try {
    return mode === 'folded'
      ? JSON.stringify(value, null, 2)
      : JSON.stringify(value, resultFieldForDisplay, 2);
  } catch {
    return String(value);
  }
}

/** Shared localized verdict for run rows, run details and latest-run summaries. */
export function getLatestExecutionStatus(
  execution: CronJobExecution | null | undefined,
  copy: {
    status: Record<Exclude<CronJobStatus, 'incomplete'> | 'none', string>;
    permissionDeniedBadge: string;
    cloudPermissionDeniedDeclinedBadge?: string;
    cloudPermissionDeniedNotApprovedBadge?: string;
    incompleteBadge: string;
    partialReportBadge?: string;
  },
  wakeCopy?: { skippedBadge: string },
): { label: string; className: string } {
  if (!execution) {
    return { label: copy.status.none, className: 'text-zinc-300 bg-zinc-500/10' };
  }
  if (isPermissionDeniedExecution(execution)) {
    const marker = (execution.result as { permissionDenied: unknown }).permissionDenied;
    if (execution.runsOn === 'cloud') {
      const label = isUserOnlyCronDenial(marker)
        ? (copy.cloudPermissionDeniedDeclinedBadge ?? copy.permissionDeniedBadge)
        : (copy.cloudPermissionDeniedNotApprovedBadge ?? copy.permissionDeniedBadge);
      return { label, className: 'text-badge-warning bg-amber-500/10' };
    }
    const partial = (marker as { partialReport?: boolean }).partialReport === true;
    return {
      label: partial ? (copy.partialReportBadge ?? copy.incompleteBadge) : copy.permissionDeniedBadge,
      className: 'text-badge-warning bg-amber-500/10',
    };
  }
  if (wakeCopy && readWakeSkipFromResult(execution.result)) {
    return { label: wakeCopy.skippedBadge, className: 'text-zinc-300 bg-zinc-500/10' };
  }
  if (execution.status === 'incomplete'
    || (execution.status === 'completed' && execution.runsOn !== 'cloud' && isIncompleteCronResult(execution.result))) {
    return { label: copy.incompleteBadge, className: 'text-badge-warning bg-amber-500/10' };
  }
  return { label: copy.status[execution.status], className: getExecutionStatusClassName(execution.status) };
}
