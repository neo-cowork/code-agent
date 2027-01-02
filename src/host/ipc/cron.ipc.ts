import { recordArtifactConfirmation, saveArtifactRefresh, triggerArtifactAction } from '../cron/artifactActions';
import { validateCronGroupingSource } from '../cron/cronGroupingSource';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
// ============================================================================
// Cron IPC Handlers
// ============================================================================

import { loadCronExecutionForSession, loadCronExecutionsForSessions } from '../cron/cronPersistence';
import { loadCronEventStats } from '../cron/cronEventStats';
import { ipcHost } from '../platform';
import { broadcastToRenderer } from '../platform/windowBridge';
import { IPC_CHANNELS, type IPCResponse } from '../../shared/ipc';
import type { RawDomainRouteHandlers } from '../../shared/ipc/domainRoutes';
import { CronSchemas, ScheduleDraftAckSchema, ScheduleDraftRefSchema, SchedulePreapprovalInputSchema, type CronDomainRequest } from '../../shared/ipc/schemas/cron';
import { defineDomainRoutes, installDomainRoutes } from './domainRoutes/registry';
import { acknowledgeScheduleDraft, confirmScheduleDraftRequest, getScheduleDraftRequest } from '../cron/scheduleDraftRequests';
import { getSessionManager } from '../services/infra/sessionManager';
import { getCronPreapprovalReview } from '../cron/cronPreapproval';
import { CRON_PREAPPROVAL_CHANGED } from '../../shared/cronPreapproval';
import { getCronService } from '../cron/cronService';
import { parkedSiblingsCoveredByGrant } from '../cron/cronWriteGrant';
import { buildScheduleGenerationClock } from '../cron/scheduleGenerationClock';
import { CRON_CLOUD_NOT_CONFIGURED, SCHEDULE_GENERATION_FAILURE } from '../../shared/constants/cronErrors';
import { MODEL_MAX_TOKENS, getModelMaxOutputTokens } from '../../shared/constants';
import { CRON_EVENT_TRIGGER } from '../../shared/constants/cronEventTrigger';
import { CloudNotConfiguredError } from '../cron/cronCloudErrors';
import { getConnectorRegistry } from '../connectors/registry';
import { isAppleEventsDenied } from '../connectors/native/osascript';
import { ModelRouter } from '../model/modelRouter';
import { createLogger } from '../services/infra/logger';
import { resolveSessionDefaultModelConfig } from '../services/core/sessionDefaults';
import type { CreateCronJobDefinition, CronJobDefinition, CronMailSourcesResult } from '../../shared/contract/cron';

async function withPreapprovalReview(save: () => Promise<IPCResponse>): Promise<IPCResponse> {
  try {
    return await save();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== CRON_PREAPPROVAL_CHANGED) throw error;
    return { success: false, error: { code: CRON_PREAPPROVAL_CHANGED, message: CRON_PREAPPROVAL_CHANGED } };
  }
}

const logger = createLogger('CronIPC');

type CreateCronJobPayload = CreateCronJobDefinition;
type UpdateCronJobPayload = Partial<Omit<CronJobDefinition, 'id' | 'createdAt'>>;
type CronJobFilterPayload = { enabled?: boolean; tags?: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getStringField(source: unknown, field: string): string | undefined {
  if (!isRecord(source)) return undefined;
  const value = source[field];
  return typeof value === 'string' ? value : undefined;
}

function getPreapprovalConfirmation(source: unknown): string | null | undefined {
  if (!isRecord(source) || !Object.hasOwn(source, 'preapprovalConfirmation')) return undefined;
  const value = source.preapprovalConfirmation;
  return typeof value === 'string' || value === null ? value : undefined;
}

function getNumberField(source: unknown, field: string): number | undefined {
  if (!isRecord(source)) return undefined;
  const value = source[field];
  return typeof value === 'number' ? value : undefined;
}

function getSessionIdsField(source: unknown): string[] {
  const value = isRecord(source) ? source.sessionIds : undefined;
  if (!Array.isArray(value)) throw new Error('Invalid session ids');
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
}

function getCronJobFilter(source: unknown): CronJobFilterPayload | undefined {
  if (!isRecord(source)) return undefined;
  const filter = source.filter;
  if (!isRecord(filter)) return undefined;
  const result: CronJobFilterPayload = {};
  if (typeof filter.enabled === 'boolean') result.enabled = filter.enabled;
  if (Array.isArray(filter.tags) && filter.tags.every(tag => typeof tag === 'string')) {
    result.tags = filter.tags;
  }
  return result;
}

function getCreateCronJobPayload(source: unknown): CreateCronJobPayload {
  if (!isRecord(source)) throw new Error('Invalid cron job payload');
  // runCount 是只读结算字段（contract/cron.ts）：外部传入一律丢弃，不许借创建重置计数。
  const { runCount: _droppedRunCount, scheduleDraftRequest: _draftRef, preapprovalConfirmation: _confirmation, ...payload } = source;
  if (isRecord(payload.action) && payload.action.type === 'agent') {
    payload.action = { ...payload.action, allowedPersonalSkillIds: normalizePersonalSkillIds(payload.action.allowedPersonalSkillIds) };
  }
  return payload as unknown as CreateCronJobPayload;
}

function getUpdateCronJobRequest(source: unknown): { jobId: string; updates: UpdateCronJobPayload } {
  if (!isRecord(source)) throw new Error('Invalid cron job update payload');
  const jobId = getStringField(source, 'jobId');
  const updates = source.updates;
  if (!jobId || !isRecord(updates)) throw new Error('Invalid cron job update payload');
  // 同上：外部不许借更新改写 runCount；内部结算走 CronService 自己的窄写通道。
  const { runCount: _droppedRunCount, ...restUpdates } = updates;
  if (isRecord(restUpdates.action) && restUpdates.action.type === 'agent') {
    restUpdates.action = { ...restUpdates.action, allowedPersonalSkillIds: normalizePersonalSkillIds(restUpdates.action.allowedPersonalSkillIds) };
  }
  return { jobId, updates: restUpdates as unknown as UpdateCronJobPayload };
}

/**
 * 列出 mail 触发源可绑定的账号与邮箱（N-TRIGGER-MAIL-CREATE-ENTRY-K1）。失败分类
 * 与 cronMailPoller 的 createDefaultMailReader 同构：未注册（设置里没启用）=
 * connector-not-enabled；探测不过（未授权/授权被拒）= not-authorized；readiness
 * unavailable（非 macOS）= unsupported-platform；list_accounts 抛错 = read-error，
 * 但错误内容是 Apple Events 授权被拒（-1743）时归 not-authorized——缓存 readiness
 * 已 ready（早前探测通过、授权后被撤销且不失效）或其它路径先到 list_accounts 时，
 * -1743 只会在这里出现，按错误内容分类才能覆盖（FB-541）。
 * readiness 非 ready 时先补一次 probe_access（重启后 readiness 回 unchecked，已授权
 * 用户不该被逼去设置再点一次）。每个非 ok 分支都带 reason 记日志（降级留痕）；ok
 * 分支记一条带 accountCount 的 info（零账号、单账户邮箱降级照样算成功）。
 */
async function listMailSources(): Promise<CronMailSourcesResult> {
  const mailConnector = getConnectorRegistry().get('mail');
  if (!mailConnector) {
    logger.warn('listMailSources unavailable (reason: connector-not-enabled): mail connector is not registered');
    return { ok: false, reason: 'connector-not-enabled' };
  }
  const readiness = mailConnector.getCachedStatus?.().readiness;
  if (readiness === 'unavailable') {
    logger.warn('listMailSources unavailable (reason: unsupported-platform): mail connector reports unavailable');
    return { ok: false, reason: 'unsupported-platform' };
  }
  if (readiness !== 'ready') {
    try {
      await mailConnector.execute('probe_access', {});
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logger.warn(`listMailSources unavailable (reason: not-authorized, cached readiness: ${readiness ?? 'unknown'}): ${detail}`);
      return { ok: false, reason: 'not-authorized', detail };
    }
  }
  try {
    const accountsResult = await mailConnector.execute('list_accounts', {});
    const accounts = (Array.isArray(accountsResult.data) ? accountsResult.data : [])
      .filter((item): item is { name: string } => isRecord(item) && typeof item.name === 'string' && item.name.trim() !== '')
      .map((item) => ({ name: item.name }));
    const mailboxesByAccount: Record<string, string[]> = {};
    for (const account of accounts) {
      try {
        const mailboxesResult = await mailConnector.execute('list_mailboxes', { account: account.name });
        const rawMailboxes = Array.isArray(mailboxesResult.data) ? mailboxesResult.data : [];
        const mailboxes = rawMailboxes
          .filter((item): item is { account: string; name: string } =>
            isRecord(item) && typeof item.name === 'string' && item.name.trim() !== '')
          // list_mailboxes 不带 account 过滤时返回所有账户的邮箱，按 account 字段收窄。
          .filter((item) => !item.account || item.account === account.name)
          .map((item) => item.name);
        mailboxesByAccount[account.name] = mailboxes;
      } catch (error) {
        // 授权被拒（-1743）是整体授权状态变化（用户撤销了自动化授权），不是单
        // 账户的目录问题：rethrow 让整个调用落进下面的 not-authorized 分支，而
        // 不是把该账户降级成空列表让用户以为没有邮箱。其余错误照旧单账户降级：
        // 该账户回落空列表（UI 回落默认 INBOX），其余账户照常，失败记日志可区分。
        if (isAppleEventsDenied(error)) throw error;
        const detail = error instanceof Error ? error.message : String(error);
        logger.warn(`listMailSources mailbox listing failed for account ${account.name}: ${detail}`);
        mailboxesByAccount[account.name] = [];
      }
    }
    // 成功分支也留痕（N-FIX-LISTMAILSOURCES-SUCCESS-LOG-AND-COPY）：包着它的 IPC 响应
    // 对 ok:false 一样报 success:true，原生复验要靠紧随「重试」出现的这一条确认真的
    // 读到了账号。只记过滤后的账号数，不带账号名/地址/邮箱名。
    logger.info('listMailSources succeeded', { accountCount: accounts.length });
    return { ok: true, accounts, mailboxesByAccount };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // -1743（Apple Events 授权被拒）从 read-error 里细分出来：渲染层对
    // not-authorized 给「去设置」，对 read-error 只给永远无效的重试。
    if (isAppleEventsDenied(error)) {
      logger.warn(`listMailSources unavailable (reason: not-authorized): ${detail}`);
      return { ok: false, reason: 'not-authorized', detail };
    }
    logger.warn(`listMailSources unavailable (reason: read-error): ${detail}`);
    return { ok: false, reason: 'read-error', detail };
  }
}

/**
 * webhook hook 注册/轮换。{url, token} 只在成功响应的 data 里出现一次；失败分支
 * 只带不含密钥的主机消息（失败时本就没有密钥），云端未配置用独立 code 供渲染层本地化。
 */
async function runWebhookHookAction(operation: 'register' | 'rotate', payload: unknown): Promise<IPCResponse> {
  const jobId = getStringField(payload, 'jobId');
  if (!jobId) throw new Error('Invalid cron job id');
  const cronService = getCronService();
  try {
    const secret = operation === 'register'
      ? await cronService.registerWebhookHook(jobId)
      : await cronService.rotateWebhookHook(jobId);
    return { success: true, data: secret };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.warn(`Cron webhook hook ${operation} failed for job ${jobId}: ${message}`);
    return {
      success: false,
      error: { code: error instanceof CloudNotConfiguredError ? CRON_CLOUD_NOT_CONFIGURED : 'CRON_ERROR', message },
    };
  }
}

const CRON_GENERATION_SYSTEM_PROMPT = `你是一个定时任务配置助手。根据用户的自然语言描述，生成定时任务的 JSON 配置。

只返回一个 JSON 对象，不要有其他文字。JSON 格式如下：

{
  "name": "任务名称",
  "description": "任务描述",
  "enabled": true,
  "scheduleType": "every" | "cron" | "at" | "event",
  "schedule": {
    // every 类型: { "type": "every", "interval": 数字, "unit": "seconds"|"minutes"|"hours"|"days" }
    // cron 类型: { "type": "cron", "expression": "cron表达式", "timezone": "当前时间锚点中的主机 IANA 时区" }
    // at 类型: { "type": "at", "datetime": "本地墙上时间 YYYY-MM-DDTHH:mm（不带 Z 或偏移）" }
    // event 类型: { "type": "event", "source": "channel", "eventName": "message" }
    //   或邮件监听: { "type": "event", "source": "connector", "connector": "mail", "eventName": "message" }
  },
  "action": {
    // agent 类型（最常用）: { "type": "agent", "agentType": "default", "prompt": "要让 AI 智能体执行的任务描述" }
    // shell 类型: { "type": "shell", "command": "命令" }
    // webhook 类型: { "type": "webhook", "url": "地址", "method": "POST", "headers": {}, "body": {} }
  },
  "tags": ["标签"],
  "maxRetries": 0,
  "timeout": null,
  "restatement": {
    "what": "用一句平实的话说明会检查什么",
    "notifyWhen": "用一句平实的话说明什么变化值得通知"
  }
}

注意：
- Only for recurring agent tasks explicitly asking to compare against the previous check and report changes or new items, add "context": {"trackChanges": true} inside action. Omit for reminders, one-time tasks, routine summaries, opt-outs and ambiguous requests. Never invent a previous snapshot.
- 动作类型判断：用户描述「让 AI 做某事」（调研/分析/写作/总结/巡检/汇报/监控并通知等需智能体执行的任务）→ 用 agent，把要执行的任务原样填进 prompt，agentType 填 "default"；只有明确是 shell 命令或脚本（如「运行 backup.sh」「执行 git pull」）才用 shell。多数自然语言任务应该用 agent。
- cron 的 timezone 默认使用当前时间锚点中的 IANA 时区；只有用户明确指定其他时区（如北京时间、纽约时间）时，才使用该时区对应的 IANA 名称。
- 尽量从描述中推断合理的调度方式和参数
- 用户指定具体钟点（如 9am、3pm、9:30、每天早上9点、今晚8点半）时，cron 的小时和分钟必须严格等于用户说的时间：9am → 0 9 * * *，3pm → 小时15分钟0，9:30 → 小时9分钟30，今晚8点半 → 20:30。命名钟点不需要再说「整点」，禁止错峰或改动分钟。
- 只有晚间/夜间词、没有具体钟点（每晚、每天晚上、每夜、nightly）时，cron 固定用小时 22 分钟 0，不错峰、不要落到早上 9 点。
- 错峰只适用于没有指定具体钟点的请求（如每小时、每天、每天早晨），cron 分钟位可用非 0 值（如 17）；"every" 间隔类型不受影响（会自动错峰）。
- 事件监听：用户想「盯着/监听某个群或会话，来了新消息就做某事」（如「关注发布群，有人提到发布就总结给我」「群里有消息就提醒我」）→ scheduleType 用 "event"，schedule 基础为 { "type": "event", "source": "channel", "eventName": "message" }；用户若限定了要处理哪类消息（如「只处理催款的」），可在 schedule 里加可选 "prefilter"：只写「处理哪些消息」的条件，一句话、不超过 ${CRON_EVENT_TRIGGER.MAX_PREFILTER_CHARS} 字，任务本身仍写在 action.prompt；用户明确说了每小时最多运行几次时，可加可选 "maxRunsPerHour"：整数，范围 ${CRON_EVENT_TRIGGER.MIN_MAX_RUNS_PER_HOUR}-${CRON_EVENT_TRIGGER.MAX_MAX_RUNS_PER_HOUR}；用户没说就两个字段都省略，并在返回 JSON 顶层加 "groupName": 用户原话提到的群名（字符串；用户没点名具体群就省略这个字段）。不要编造 accountId 或 chatId——账号和群由用户稍后在确认卡里自己选。event 类型的动作必须是 agent。
- 邮件监听：用户说「有新邮件时/来新邮件就做某事」（如「新邮件到了把它整理成待办」）→ scheduleType 用 "event"，schedule 基础为 { "type": "event", "source": "connector", "connector": "mail", "eventName": "message" }；用户若限定了要处理哪类消息（如「只处理催款的」），可在 schedule 里加可选 "prefilter"：只写「处理哪些消息」的条件，一句话、不超过 ${CRON_EVENT_TRIGGER.MAX_PREFILTER_CHARS} 字，任务本身仍写在 action.prompt；用户明确说了每小时最多运行几次时，可加可选 "maxRunsPerHour"：整数，范围 ${CRON_EVENT_TRIGGER.MIN_MAX_RUNS_PER_HOUR}-${CRON_EVENT_TRIGGER.MAX_MAX_RUNS_PER_HOUR}；用户没说就两个字段都省略。不要编造 accountId 或 mailbox——邮件账号和邮箱由用户稍后在确认卡里自己选。event 类型的动作必须是 agent。
- 可选地返回 restatement；其中 what 和 notifyWhen 都必须是面向用户的平实完整句子。若无法可靠推断，可省略整个 restatement 对象。
- restatement.what 和 restatement.notifyWhen 都不得提及任务多久运行一次或何时运行（不写间隔、频率、钟点，如「每两分钟」「每天 9 点」）；运行时间由 schedule 字段单独展示。
- 只返回 JSON，不要任何解释`;

const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

/** 模型回复里的 restatement.what / notifyWhen 是否含 CJK 字符；回复解析不了按「没有」处理（后续走原有 PARSE_ERROR 分支）。 */
function restatementHasCjk(raw: string): boolean {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return false;
  try {
    const restatement = (JSON.parse(match[0]) as { restatement?: unknown }).restatement;
    if (!isRecord(restatement)) return false;
    return [restatement.what, restatement.notifyWhen].some((v) => typeof v === 'string' && CJK_CHAR.test(v));
  } catch {
    return false;
  }
}

/** 回复里能抠出完整可解析的 JSON 对象（与下游 PARSE 步骤同一取法）；撞上限时只被截掉了对象之后的多余文字也算完整。 */
function hasCompleteJsonObject(raw: string): boolean {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return false;
  try {
    return isRecord(JSON.parse(match[0]));
  } catch {
    return false;
  }
}

const CRON_RESTATEMENT_ENGLISH_RETRY_NOTE =
  '\nYour previous answer wrote restatement.what or restatement.notifyWhen in Chinese. Rewrite both sentences in English only.';

/** 截断重试时追加到 system：让模型收短输出，同时让重试请求换 InferenceCache key（不回放被截断的首答）。 */
const CRON_TRUNCATED_RETRY_NOTE =
  '\nYour previous answer was cut off before the JSON object was complete. Return only the complete JSON object and keep every text value short.';

/** UI 语言指令：restatement 两句话的语言必须显式声明，模型不会自己从界面语言推断。 */
const CRON_RESTATEMENT_LANGUAGE_DIRECTIVE = {
  en: '\n\nLanguage: write restatement.what and restatement.notifyWhen in English.',
  zh: '\n\nLanguage: write restatement.what and restatement.notifyWhen in Chinese (简体中文).',
} as const;

/**
 * cron 域单源路由表（RQ-183 续作·CRON 刀）：原 domain switch 逐 case 平移为 handler（rawResponse：
 * handler 仍返回完整 IPCResponse，含 generateFromPrompt 的 INVALID_INPUT / PARSE_ERROR 失败响应，
 * 逐字不变）；每个 handler 按请求取 getCronService()（同原 switch 每请求取一次）；未知 action →
 * UNKNOWN_ACTION `Unknown cron action: <action>`；抛错 → CRON_ERROR + 同款日志。
 */
const cronHandlers: RawDomainRouteHandlers<CronDomainRequest, void> = {
  getGroupListenCheck: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    return { success: true, data: getCronService().getGroupListenCheck(jobId) } satisfies IPCResponse;
  },
  startGroupListenCheck: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    return { success: true, data: getCronService().getGroupListenCheck(jobId, true) } satisfies IPCResponse;
  },
  listJobs: async (_ctx, payload) => {
    const cronService = getCronService();
    const filter = getCronJobFilter(payload);
    const jobs = cronService.listJobs(filter);
    return { success: true, data: jobs } satisfies IPCResponse;
  },
  registerWebhookHook: async (_ctx, payload) => runWebhookHookAction('register', payload),
  rotateWebhookHook: async (_ctx, payload) => runWebhookHookAction('rotate', payload),
  ensureCloudStream: async () => {
    getCronService().ensureCloudStream();
    return { success: true } satisfies IPCResponse;
  },
  listMailSources: async () => {
    // 可用性结果（含 ok:false 的 reason 分类）走 success:true + data：这是结构化的
    // 「现在能不能选账号」陈述，不是 IPC 层错误；渲染层按 reason 给可区分提示。
    return { success: true, data: await listMailSources() } satisfies IPCResponse;
  },
  getScheduleDraftRequest: async (_ctx, payload) => {
    const sessionId = getStringField(payload, 'sessionId');
    const request = sessionId ? getScheduleDraftRequest(sessionId) : null;
    const session = request && await getSessionManager().getSession(request.sessionId, 1);
    return { success: true, data: session ? getScheduleDraftRequest(request.sessionId) : null } satisfies IPCResponse;
  },
  ackScheduleDraft: async (_ctx, payload) => {
    const ack = ScheduleDraftAckSchema.parse(payload);
    const request = getScheduleDraftRequest(ack.sessionId);
    const accepted = request?.requestId === ack.requestId
      && Boolean(await getSessionManager().getSession(ack.sessionId, 1))
      && acknowledgeScheduleDraft(ack);
    return { success: true, data: accepted } satisfies IPCResponse;
  },
  getSchedulePreapproval: async (_ctx, payload) => {
    const { jobId, ...prompt } = SchedulePreapprovalInputSchema.parse(payload);
    const previous = jobId ? getCronService().getJob(jobId) : undefined;
    const { preview, alreadyReviewed } = getCronPreapprovalReview(prompt, previous);
    return { success: true, data: alreadyReviewed ? null : preview } satisfies IPCResponse;
  },
  saveArtifactRefresh: async (_ctx, payload) => ({
    success: true, data: await saveArtifactRefresh(getCronService(), payload),
  }),
  createJob: async (_ctx, payload) => {
    const input = validateCronGroupingSource(getCreateCronJobPayload(payload));
    const confirmation = getPreapprovalConfirmation(payload);
    const hasDraftRequest = isRecord(payload) && 'scheduleDraftRequest' in payload;
    // Tool drafts have no user-editable handoff. Keep composer handoffs intact.
    if (hasDraftRequest && input.metadata) {
      input.metadata = { ...input.metadata };
      delete input.metadata.handoffPrompt;
      delete input.metadata.nextStage;
    }
    const createJob = () => confirmation !== undefined || hasDraftRequest
      ? getCronService().createJob(input, confirmation ?? null)
      : getCronService().createJob(input);
    return withPreapprovalReview(async () => {
      let job: CronJobDefinition | null;
      if (hasDraftRequest) {
        const { sessionId, requestId } = ScheduleDraftRefSchema.parse(payload.scheduleDraftRequest);
        const session = await getSessionManager().getSession(sessionId, 1);
        job = session ? await confirmScheduleDraftRequest(sessionId, requestId, createJob) : null;
        if (!job) return { success: false, error: { code: 'SCHEDULE_DRAFT_UNAVAILABLE', message: 'This draft is no longer available.' } };
        recordArtifactConfirmation(job, 'task');
      } else {
        job = await createJob();
      }
      return { success: true, data: job };
    });
  },
  updateJob: async (_ctx, payload) => {
    const cronService = getCronService();
    const { jobId, updates } = getUpdateCronJobRequest(payload);
    const confirmation = getPreapprovalConfirmation(payload);
    return withPreapprovalReview(async () => {
      const job = confirmation === undefined
        ? await cronService.updateJob(jobId, updates)
        : await cronService.updateJob(jobId, updates, confirmation);
      return { success: true, data: job };
    });
  },
  grantLoginPassThrough: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const siteOrigin = getStringField(payload, 'siteOrigin');
    if (!siteOrigin) throw new Error('Invalid cron login pass-through origin');
    const job = await cronService.grantLoginPassThrough(jobId, siteOrigin);
    return { success: true, data: job } satisfies IPCResponse;
  },
  resumeJob: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const job = await cronService.resumeJob(jobId);
    return { success: true, data: job } satisfies IPCResponse;
  },
  // N-RESIDENT-SCHEDULE-KEEPALIVE-DAEMON-FU1：写授权是用户在任务详情面板的显式同意
  // 动作（同 grantLoginPassThrough 的先例），文件夹解析在 cronWriteGrant.ts。
  grantWriteScope: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const job = await cronService.grantWriteScope(jobId);
    return { success: true, data: job } satisfies IPCResponse;
  },
  // 审批卡「一键允许此任务写这个文件夹」：授权 + 放行当前停车请求（专用动作，文件夹 host 侧重推导）。
  grantWriteFolderFromParkedApproval: async (_ctx, payload) => {
    const requestId = getStringField(payload, 'requestId');
    if (!requestId) throw new Error('Invalid parked approval request id');
    const { getDatabase } = await import('../services/core/databaseService');
    const repo = getDatabase().getPendingApprovalRepo();
    const grant = await getCronService().grantWriteFolderFromParkedApproval(requestId, (id) => repo.getById(id));
    if (grant.status === 'rejected') {
      logger.warn('Parked write folder grant rejected', { requestId, reason: grant.reason });
      return { success: true, data: { grant, released: false } } satisfies IPCResponse;
    }
    const sessionId = getStringField(JSON.parse(repo.getById(requestId)?.payloadJson ?? '{}'), 'sessionId');
    const { getTaskManager } = await import('../task/TaskManager');
    const outcome = sessionId
      ? getTaskManager().handlePermissionResponse(sessionId, requestId, 'allow')
      : 'no_session';
    // 同一轮并行发出、已先停车的兄弟写请求：授权范围内的一并放行（范围外的仍等人逐个批）。
    // 仅 granted：kept_existing 时没有落库新授权，兄弟请求不在授权范围内，只放行被点的这一条。
    const siblings = sessionId && grant.status === 'granted'
      ? parkedSiblingsCoveredByGrant(repo.listByKindAndStatus('tool_approval', 'pending'), sessionId, grant.folder, requestId)
      : [];
    for (const siblingId of siblings) {
      if (sessionId) getTaskManager().handlePermissionResponse(sessionId, siblingId, 'allow');
    }
    logger.info('Parked write folder grant applied, request released', {
      requestId, status: grant.status, folder: grant.folder, jobId: grant.jobId, outcome, siblingsReleased: siblings.length,
    });
    return { success: true, data: { grant, released: outcome === 'delivered' } } satisfies IPCResponse;
  },
  revokeWriteScope: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const job = await cronService.revokeWriteScope(jobId);
    return { success: true, data: job } satisfies IPCResponse;
  },
  replayDeniedApproval: async (_ctx, payload) => {
    const executionId = getStringField(payload, 'executionId');
    const approvalId = getStringField(payload, 'approvalId');
    if (!executionId || !approvalId) throw new Error('Invalid denied approval replay payload');
    const { replayDeniedApproval } = await import('../cron/replayDeniedApproval');
    const outcome = await replayDeniedApproval({ executionId, approvalId, source: 'app', detach: true });
    return { success: true, data: outcome } satisfies IPCResponse;
  },
  deleteJob: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const result = await cronService.deleteJob(jobId);
    return { success: true, data: result } satisfies IPCResponse;
  },
  triggerJob: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const execution = isRecord(payload) && 'artifactConfirmation' in payload
      ? await triggerArtifactAction(cronService, jobId, payload.artifactConfirmation)
      : await cronService.triggerJob(jobId);
    return { success: true, data: execution } satisfies IPCResponse;
  },
  getExecutions: async (_ctx, payload) => {
    const cronService = getCronService();
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const limit = getNumberField(payload, 'limit');
    const executions = cronService.getJobExecutions(jobId, limit);
    return { success: true, data: executions } satisfies IPCResponse;
  },
  getExecutionForSession: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    const sessionId = getStringField(payload, 'sessionId');
    if (!jobId || !sessionId) throw new Error('Invalid cron job or session id');
    const execution = loadCronExecutionForSession(jobId, sessionId);
    const data = execution && {
      id: execution.id,
      jobId: execution.jobId,
      sessionId: execution.sessionId,
      status: execution.status,
      pushNote: execution.pushNote,
    };
    return { success: true, data } satisfies IPCResponse;
  },
  // 侧栏逐行终态：一次按会话批量取各自那一次运行的完整执行记录（含 result，判需处理/未完成要用）。
  getExecutionsForSessions: async (_ctx, payload) => {
    const sessionIds = getSessionIdsField(payload);
    return { success: true, data: loadCronExecutionsForSessions(sessionIds) } satisfies IPCResponse;
  },
  getEventDecisions: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const limit = getNumberField(payload, 'limit');
    return { success: true, data: getCronService().getEventDecisions(jobId, limit) } satisfies IPCResponse;
  },
  getEventStats: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    return { success: true, data: loadCronEventStats(jobId) } satisfies IPCResponse;
  },
  getEventActionModeChange: async (_ctx, payload) => {
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    return { success: true, data: getCronService().getEventActionModeChange(jobId) } satisfies IPCResponse;
  },
  setEventActionMode: async (_ctx, payload) => {
    // 唯一能把事件自动化切到 auto 的入口（renderer 侧为确认弹窗动作）；updateJob 里的 actionMode 被忽略。
    const jobId = getStringField(payload, 'jobId');
    if (!jobId) throw new Error('Invalid cron job id');
    const mode = getStringField(payload, 'mode');
    if (mode !== 'observe' && mode !== 'auto') throw new Error('Invalid cron action mode');
    return { success: true, data: await getCronService().setEventActionMode(jobId, mode) } satisfies IPCResponse;
  },
  getRecentExecutions: async (_ctx, payload) => {
    const cronService = getCronService();
    const limit = getNumberField(payload, 'limit');
    const executions = cronService.getRecentExecutions(limit);
    return { success: true, data: executions } satisfies IPCResponse;
  },
  getStats: async (_ctx, _payload) => {
    const cronService = getCronService();
    const stats = cronService.getStats();
    return { success: true, data: stats } satisfies IPCResponse;
  },
  generateFromPrompt: async (_ctx, payload) => {
    const prompt = getStringField(payload, 'prompt');
    if (!prompt?.trim()) {
      return { success: false, error: { code: 'INVALID_INPUT', message: '请输入任务描述' } } satisfies IPCResponse;
    }
    const language = getStringField(payload, 'language');
    const languageDirective = language === 'en' || language === 'zh' ? CRON_RESTATEMENT_LANGUAGE_DIRECTIVE[language] : '';
    const router = new ModelRouter();
    const hostTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const clock = buildScheduleGenerationClock(new Date(), hostTimeZone);
    // 调用当下解析用户配置的默认 provider/model。没配过才落到出厂默认。
    const { provider, model } = resolveSessionDefaultModelConfig();
    // 回复撞 max_tokens（finishReason length/max_tokens）时残缺的 JSON 不能按「没写 JSON」处理：
    // 整个调用只放大一次上限（不超过模型输出上限）并追加截断说明重试，仍截断就返回 TRUNCATED_RESPONSE。
    const retryMaxTokens = Math.min(MODEL_MAX_TOKENS.DEFAULT, getModelMaxOutputTokens(model));
    let maxTokens: number = MODEL_MAX_TOKENS.COMPACT;
    let truncatedRetryNote = '';
    let attempt = 0;
    const chatOnce = async (retryNote = ''): Promise<string | null> => {
      attempt += 1;
      const reply = await router.chat({
        provider,
        model,
        messages: [
          { role: 'system', content: CRON_GENERATION_SYSTEM_PROMPT + clock.anchor + languageDirective + truncatedRetryNote + retryNote },
          { role: 'user', content: prompt.trim() },
        ],
        maxTokens,
      });
      const content = reply.content || '';
      if (reply.finishReason !== 'length' && reply.finishReason !== 'max_tokens') return content;
      // JSON 对象已经完整、只截掉了后面的多余文字：照常用，不重试也不丢草案。
      const jsonComplete = hasCompleteJsonObject(content);
      // 上限字段不能叫 maxTokens：日志脱敏会把键名含 token 的值一律打成 ***REDACTED***。
      logger.warn('Schedule draft reply truncated', { reason: 'truncated', attempt, provider, model, outputCap: maxTokens, contentLength: content.length, jsonComplete });
      if (jsonComplete) return content;
      if (truncatedRetryNote) return null;
      maxTokens = retryMaxTokens;
      truncatedRetryNote = CRON_TRUNCATED_RETRY_NOTE;
      return chatOnce(retryNote);
    };
    let raw = await chatOnce();
    // 英文界面下模型偶尔仍写中文复述：重试一次；重试结果原样采用（notifyWhen 是通知门规则，不在卡层替换）。
    // 重试请求必须与首次不同——router.chat 有进程内 InferenceCache，逐字相同的请求会直接回放首次的中文结果。
    if (raw !== null && language === 'en' && restatementHasCjk(raw)) raw = await chatOnce(CRON_RESTATEMENT_ENGLISH_RETRY_NOTE);
    if (raw === null) {
      return {
        success: false,
        error: { code: SCHEDULE_GENERATION_FAILURE.TRUNCATED, message: 'The model reply was cut off before the schedule draft was complete' },
      } satisfies IPCResponse;
    }
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      logger.warn('Schedule draft reply unparsable', { reason: 'parse_failed', detail: 'no_json', attempt, provider, model, contentLength: raw.length });
      return { success: false, error: { code: SCHEDULE_GENERATION_FAILURE.PARSE, message: 'AI 返回格式异常，请重试或换个描述方式' } } satisfies IPCResponse;
    }
    try {
      const draft: unknown = JSON.parse(jsonMatch[0]);
      if (isRecord(draft) && isRecord(draft.schedule) && draft.schedule.type === 'at') {
        draft.schedule.datetime = clock.toTimestamp(draft.schedule.datetime);
      }
      if (isRecord(draft) && isRecord(draft.schedule) && draft.schedule.type === 'cron') {
        try {
          const timeZone = draft.schedule.timezone;
          if (typeof timeZone !== 'string' || !timeZone.trim()) throw new RangeError('Invalid cron timezone');
          new Intl.DateTimeFormat('en-US', { timeZone }).format();
        } catch {
          draft.schedule.timezone = hostTimeZone;
        }
      }
      return { success: true, data: draft } satisfies IPCResponse;
    } catch (error) {
      // 这里既接 JSON.parse 的 SyntaxError，也接 at 墙上时间换算失败；日志分开记，不带回复原文。
      const detail = error instanceof SyntaxError ? 'invalid_json' : 'invalid_datetime';
      logger.warn('Schedule draft reply unparsable', { reason: 'parse_failed', detail, attempt, provider, model, contentLength: raw.length });
      return { success: false, error: { code: SCHEDULE_GENERATION_FAILURE.PARSE, message: 'AI 返回的 JSON 解析失败，请重试' } } satisfies IPCResponse;
    }
  },
};

const cronRoutes = defineDomainRoutes<CronDomainRequest, void>(CronSchemas.REQUEST, cronHandlers, {
  rawResponse: true,
  unknownActionCode: 'UNKNOWN_ACTION',
  unknownActionMessage: (action) => `Unknown cron action: ${String(action)}`,
  mapError: (error) => {
    logger.error('Cron IPC error:', error);
    return { code: error instanceof CloudNotConfiguredError ? CRON_CLOUD_NOT_CONFIGURED : 'CRON_ERROR', message: error instanceof Error ? error.message : 'Unknown error' };
  },
});

let unsubscribeCronJobsChanged: (() => void) | null = null;

export function registerCronHandlers(): void {
  installDomainRoutes(ipcHost, cronRoutes, undefined);
  unsubscribeCronJobsChanged?.();
  const service = getCronService();
  unsubscribeCronJobsChanged = typeof service?.onJobsChanged === 'function'
    ? service.onJobsChanged(() => {
      try {
        broadcastToRenderer(IPC_CHANNELS.CRON_JOBS_CHANGED, undefined);
      } catch (error) {
        logger.warn('Failed to notify renderer of cron jobs change:', error);
      }
    })
    : null;
}

// 表挂装配函数对象上供 parity 门枚举（同 registerMemoryHandlers.routes 先例）
registerCronHandlers.routes = cronRoutes;
