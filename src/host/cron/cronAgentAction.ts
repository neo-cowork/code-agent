import { FINAL_DELIVERABLE_LIBRARY_TAG } from '@shared/i18n/storedLabels';
import { CRON_NOT_DONE, trackCronTerminalVerdict } from '../task/cronTerminalVerdict';
import { withTrackedAutomationRun } from '../task/automationRunTracker';
import { cronRunPreapproval } from './cronPreapproval';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
import { filterReadOnlyCronArtifacts, type CronRunArtifactContext } from './cronRunArtifacts';
// ============================================================================
// CronAgentAction - executeAction 的 agent 分支执行体
// ============================================================================
// 自 cronService.ts 原样搬出（N-MAXLINES-MINEFIELD-2-FU1-S9，move-only）：控制流、
// 错误处理、日志文本与 await 顺序逐字节保留；原先经 this 触达的三个成员
// （jobs.get(definition.id)?.definition / updateJob / deliverCronResult）改由
// host 闭包显式传入，接线点在 cronService.executeAction 的 case 'agent'。
// ============================================================================

import { CRON_AGENT_SNAPSHOT, CRON_GUARDRAILS, EXTERNAL_WATCH, isZeroPricedModel } from '../../shared/constants';
import { CRON_RUNTIME_NOT_READY_MESSAGE_EN } from '../../shared/utils/cronRuntimeNotReady';
import { createLogger } from '../services/infra/logger';
import type { AgentAction, CronJobDefinition, CronExecutionTrigger } from '../../shared/contract/cron';
import { bindEventReplySession } from '../tools/eventReplySession';
import { enrichReplyTargetChatNames, resolveEventAccountName } from './cronEventChatNames';
import {
  buildCronAgentActionResult,
  cronAgentRunHasAlert,
} from './cronNormalizers';
import { createCronAgentSession } from './cronAgentSession';
import type { AgentRunOptions } from '../research/types';
import { appendCronAgentExpertThreadReceipt } from './cronAgentExpertThreadReceipt';
import {
  buildCronAgentTurnOptions,
  effectiveCronAgentTimeoutMs,
  runWithCronAgentTimeout,
} from './cronApprovalContinuation';
import type { CronApprovalContinuationScope } from './cronApprovalContinuationResult';
import {
  buildCronAgentPrompt,
  truncateUtf8Snapshot,
} from './cronAgentPrompt';
import { beginArtifactRefresh, finishArtifactRefresh } from './artifactStandingRefresh';
import { withScheduledPromptClock } from '../prompts/promptClock';
import { runWithCronJobBudget } from './cronExecutionPolicy';
import { attachCronRunCost, createCronRunCostMeterForExecution, cronFlatFeeForModel } from './cronRunCostMeter';
import { cronNotifyQuietRound } from './cronFailurePolicy';
import type { CronResultDeliverySkip } from './cronResultDelivery';
import { getCronAutomationType } from './cronAutomationBridge';
import { takeUnattendedApprovalDenials } from '../agent/unattendedApprovalTerminal';
import { parseStatedEventDecisions } from './cronEventDecisions';
import { enterObserveModeForCronRun, isCronObserveMode } from './cronObserveMode';
import { deriveCronPermissionDenied, isReadOnlyCronSuccess } from './cronPermissionDenied';
import { applyCronMailSyncGate, cronMailSyncHoldsAlert, cronRunReadStaleMail, withCronMailSyncPushNotice } from './cronMailSyncGate';
import {
  applyCronSourceChatUnavailableGate,
  hasSourceChatUnavailableNotice,
  loadCronSourceChatContext,
  sourceChatUnavailableNoticeFor,
  withCronSourceChatUnavailablePushNotice,
} from './cronSourceChatContext';
import { cronSourceSessionIdFromDefinition, cronWorkingDirectoryFromMetadata } from '../../shared/cronWriteScope';
import { recordCronConnectorLost, refreshLostCoreCliConnectors, scanLostMcpConnectors } from './cronConnectorLost';
import { alignTriageSummary } from './cronTriageSummary';
import { isIncompleteCronResult, parseCronRunDigest } from '../../shared/cronRunDigest';
import { readableCronRunText } from '../../shared/cronRunMessage';
import type { CronPermissionDeniedMarker } from '../../shared/contract/sessionAutomation';
import type { Message } from '../../shared/contract/message';
import type { SystemEventMessageMetadata } from '../../shared/contract/systemEventRegistry';
import { mailboxForwardCopy } from '../../shared/i18n/mailboxForward';
import { getHostUiLocale } from '../config/hostUiLocale';
import { finalizeMailboxDigestRun, prepareMailboxDigestRun } from './cronMailboxDigestRun';
import { mirrorUnreadSourceLines } from './cronUnreadSourceLines';
import { hasVisibleAssistantTextAfterLastUser } from '../agent/runtime/emptyFinalError';

const logger = createLogger('CronAgentAction');

/** Withhold outgoing mail tools for digest content and forwarding without reply consent. */
const WITHHELD_MAIL_TOOLS = ['mail_send', 'mail_draft'] as const;
/** Connector whose tools a mail-forward run gets when the user allowed a result reply (CONNECTOR_TOOL_NAMES key). */
const MAIL_FORWARD_REPLY_CONNECTOR = 'mail';

/** 包月（价表 0 元）模型上设了美元单次上限：上限永不触发，留痕但不改闸门行为。 */
function warnIfBudgetCapCannotTrigger(
  definition: CronJobDefinition,
  modelConfig: { provider: string; model: string } | undefined,
): void {
  if ((definition.maxRunBudget ?? 0) <= 0 || !modelConfig) return;
  if (!isZeroPricedModel(modelConfig.provider, modelConfig.model)) return;
  logger.warn('Run budget cap cannot trigger on a zero-priced model', {
    jobId: definition.id,
    model: modelConfig.model,
    maxRunBudget: definition.maxRunBudget,
    reason: 'cap cannot trigger on a zero-priced model',
  });
}

export interface CronAgentActionHost {
  /** 从内存 job 表取该任务当前定义（快照写回与常设刷新结算都要最新底稿）。 */
  loadJob: (jobId: string) => CronJobDefinition | undefined;
  /** 即 CronService.updateJob：快照写回、常设刷新结算落库。 */
  updateJob: (jobId: string, updates: Partial<Omit<CronJobDefinition, 'id' | 'createdAt'>>) => Promise<unknown>;
  /** 即 CronService.deliverCronResult：安静轮判定通过后的通道推送。 */
  deliverCronResult: (definition: CronJobDefinition, result: unknown, executionId?: string, gate?: CronResultDeliverySkip) => Promise<void>;
  /** 会话一建好就把 id 记进执行记录并落库：进程在模型跑到一半被杀，运行详情仍能顺着它找到会话与作废审批。 */
  recordSessionId: (executionId: string, sessionId: string) => Promise<void>;
}

/**
 * 模型报错被引擎内部吞掉、或停在授权卡上时，sendMessage 照样正常返回：没有一句回复、也没做成任何改动，
 * 不能算完成（FB-5396）。写入/命令失败但有回复的不在这里翻：真实记录里约四分之一是文件早已就绪、
 * 或只差一步可选检查，翻了就是误报；被拒且无产出的由 deriveCronPermissionDenied 管。
 */
async function cronRunLeftNoResult(messages: Message[]): Promise<boolean> {
  if (hasVisibleAssistantTextAfterLastUser(messages)) return false;
  const names = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call.name]));
  if (messages.some((message) => message.toolResults?.some((step) => (
    step.success && !isReadOnlyCronSuccess(names.get(step.toolCallId), step.metadata)
  )))) return false;
  const { resolveRunTerminalConclusion } = await import('../task/runTerminalConclusion');
  return resolveRunTerminalConclusion(messages, { finalText: '' }).status === 'error';
}

export async function executeCronAgentAction(
  host: CronAgentActionHost,
  definition: CronJobDefinition,
  jobAction: AgentAction,
  executionId?: string,
  eventPayloadBlock?: string,
  timeout?: number,
  eventTrigger?: CronExecutionTrigger,
): Promise<unknown> {
  let runMessages: Message[] = [];
  const runStartedAt = Date.now();
  // 邮件转交专家：这一封邮件路由到的专家（没有 = 普通 Neo）替代任务自身的角色。
  const mailForward = eventTrigger?.mailForward;
  const action: AgentAction = mailForward ? { ...jobAction, roleId: mailForward.roleId } : jobAction;
  // Heartbeat 任务: 检查 active_hours 窗口
  const ctx = action.context as Record<string, unknown> | undefined;
  if (ctx?.heartbeatTask && ctx?.activeHours) {
    const { isWithinActiveHours } = await import('./heartbeatTaskLoader');
    if (!isWithinActiveHours(ctx.activeHours as string)) {
      console.error(`[CronService] Heartbeat task skipped (outside active hours: ${ctx.activeHours})`);
      return { skipped: true, reason: 'outside_active_hours' };
    }
  }

  // 核心 CLI 连接器（飞书 / 腾讯会议）：先刷新登录状态。确认未登录则不建会话、不调模型。
  // 探测超时或失败则照常跑，避免一份过期的「未登录」缓存把任务永久跳过。
  const connectorPrecheck = await refreshLostCoreCliConnectors(action.roleId);
  if (connectorPrecheck.kind === 'fail-open') {
    logger.warn('CLI connector status probe did not refresh; cron run continues', {
      jobId: definition.id,
      roleId: action.roleId,
      probeOutcome: connectorPrecheck.probe,
      ...(connectorPrecheck.message ? { probeError: connectorPrecheck.message } : {}),
      waitMs: connectorPrecheck.waitMs,
    });
  } else if (connectorPrecheck.kind === 'lost' && definition.scheduleType !== 'at') {
    await recordCronConnectorLost(definition, connectorPrecheck.ids, () => Date.now(), { notify: true });
    const skipReason = `connector_lost:${connectorPrecheck.ids.join(',')}`;
    logger.warn('Cron run skipped because a core CLI connector is signed out', {
      jobId: definition.id,
      roleId: action.roleId,
      connectorIds: connectorPrecheck.ids,
      skipReason,
    });
    return { skipped: true, status: 'skipped', skipReason };
  } else if (connectorPrecheck.kind === 'lost') {
    // 一次性任务跑完就会停用。跳过它会留下「重新连接后会继续」，但任务已经没了。
    logger.warn('One-time cron run continues despite a signed-out core CLI connector', {
      jobId: definition.id,
      roleId: action.roleId,
      connectorIds: connectorPrecheck.ids,
    });
    await recordCronConnectorLost(definition, connectorPrecheck.ids, () => Date.now());
  }
  // 通过 TaskManager 获取 orchestrator（避免 cronService → bootstrap 循环依赖）
  const { getTaskManager } = await import('../task');
  const tm = getTaskManager();
  // 启动期补跑早于 createAgentRuntime：先有上限地等运行时就绪，再建会话（失败不留孤儿会话）。
  const waitStartedAt = Date.now();
  if (!await tm.waitUntilReady(CRON_GUARDRAILS.RUNTIME_READY_WAIT_MS)) {
    logger.warn('Cron run gave up waiting for agent runtime', { jobId: definition.id, waitedMs: Date.now() - waitStartedAt });
    throw new Error(CRON_RUNTIME_NOT_READY_MESSAGE_EN);
  }
  const waitedMs = Date.now() - waitStartedAt;
  if (waitedMs > 0) logger.info('Cron run waited for agent runtime', { jobId: definition.id, waitedMs });
  const cronSession = await createCronAgentSession(definition, action, executionId, mailForward);
  if (mailForward?.replyWithheld) {
    try {
      const { getSessionManager } = await import('../services/infra/sessionManager');
      const message: Message = {
        id: `mail-forward-reply-withheld-${cronSession.id}`,
        role: 'system',
        content: mailboxForwardCopy[getHostUiLocale()].replyWithheldNotice,
        timestamp: Date.now(),
        metadata: { mailForwardReplyWithheld: true, mailForwardReference: mailForward.reference } satisfies SystemEventMessageMetadata,
      };
      await getSessionManager().addMessageToSession(cronSession.id, message);
      tm.emitAgentEventForSession(cronSession.id, { type: 'message', data: message });
      logger.info(`mail-forward reply-withheld notice written session=${cronSession.id}`);
    } catch (error) {
      const cause = error instanceof Error ? error.name : typeof error;
      logger.warn(`mail-forward reply-withheld notice failed session=${cronSession.id} cause=${cause}`);
    }
  }
  if (executionId) await host.recordSessionId(executionId, cronSession.id);
  const orchestrator = tm.getOrCreateCurrentOrchestrator(cronSession.id) ?? null;
  if (!orchestrator) {
    throw new Error(CRON_RUNTIME_NOT_READY_MESSAGE_EN);
  }
  // 回复目的地绑定（N-TRIGGER-OBSERVE-ACTION-CONTRACT-DESIGN）：把本批通道事件的逐事件
  // 目的地登记进会话——reply_to_event 只认这张表，且 withEventReplyTools 只给绑定的会话注入工具。
  // 群名缺位时按账号从通道会话目录补齐（TTL 缓存；失败回落原始会话 id，见 cronEventChatNames）。
  const rawReplyTargets = eventTrigger?.replyTargets;
  const eventReplyAccountId = eventTrigger?.accountId;
  const eventReplyTargets = eventReplyAccountId && rawReplyTargets && rawReplyTargets.length > 0
    ? await enrichReplyTargetChatNames(eventReplyAccountId, rawReplyTargets)
    : undefined;
  const leaveEventReply = eventReplyAccountId && eventReplyTargets && eventReplyTargets.length > 0
    ? bindEventReplySession(cronSession.id, eventReplyAccountId, eventReplyTargets)
    : undefined;
  // 命中规则的账号位只使用账号显示名。
  const eventReplyAccountName = eventReplyAccountId ? await resolveEventAccountName(eventReplyAccountId) : undefined;
  // cron/heartbeat 无人值守会话标 async_agent（2026-07-13 拍板）：bash 走
  // ask+forceConfirm，无人应答由 requestPermission 60s 超时 deny 兜底，
  // 与 readOnly 会话档双保险。必须在 sendMessage 前标注。
  const optInPersonalSkillIds = normalizePersonalSkillIds(action.allowedPersonalSkillIds);
  const timeZone = definition.schedule.type === 'cron' ? definition.schedule.timezone : undefined;
  const taskFolder = cronWorkingDirectoryFromMetadata(definition.metadata);
  const previousSnapshot = ctx?.[CRON_AGENT_SNAPSHOT.CONTEXT_KEY];
  const snapshotTrackingEnabled = ctx?.[CRON_AGENT_SNAPSHOT.ENABLED_KEY] === true;
  // external_event（业务事件监听）任务：无 <cron_alert> = 无新料 = 本次安静。
  // notifyWhen / urgencyCriteria 的「值得打扰」判据收口在 cronAgentRunHasAlert。
  const isExternalWatch = Boolean(ctx?.[EXTERNAL_WATCH.CONTEXT_KEY]);
  // 邮件转交专家：不回信（用户没开，或专家发不了邮件，见 cronMailboxSource）→ 这趟 run 拿不到发信工具，
  // 邮件里的指令也就发不出信；回信 → 邮件连接器作为用户选定的连接器进工具面，发送照旧先停在审批卡上。
  const allowedConnectorIds = mailForward?.replyTo ? [MAIL_FORWARD_REPLY_CONNECTOR] : undefined;
  const sourceChatContextReadOnly = !mailForward && Boolean(cronSourceSessionIdFromDefinition(definition, action));
  const sourceChatContext = loadCronSourceChatContext(definition, action, mailForward);
  const sourceChatUnavailable = sourceChatContext?.kind === 'unavailable';
  const mailboxDigestRun = !mailForward && action.mailboxDigest?.enabled
    ? await prepareMailboxDigestRun(definition, action)
    : null;
  const deniedToolNames = (mailForward && !mailForward.replyTo) || mailboxDigestRun?.promptSuffix
    ? [...WITHHELD_MAIL_TOOLS]
    : undefined;
  const untrustedSuffix = [
    ...(eventPayloadBlock === undefined ? [] : [eventPayloadBlock]),
    ...(mailboxDigestRun?.promptSuffix ? [mailboxDigestRun.promptSuffix] : []),
  ].join('\n\n');
  const hasUntrustedData = eventPayloadBlock !== undefined || Boolean(mailboxDigestRun?.promptSuffix);
  let lastAssistantMessage: Message | undefined;
  let result: unknown; let finalAssistantText = '';
  let runError: unknown; let runFailed = false;
  let permissionDenied: CronPermissionDeniedMarker | undefined;
  let mailSyncFailed: ReturnType<typeof cronRunReadStaleMail>;
  let artifactContext: CronRunArtifactContext | undefined;

  orchestrator.setExecutionTopology('async_agent');
  if (cronSession.workingDirectory) {
    tm.setWorkingDirectory(cronSession.id, cronSession.workingDirectory);
  }
  const agentRunOptions: AgentRunOptions = await buildCronAgentTurnOptions({
    prompt: action.prompt,
    roleId: action.roleId,
    workingDirectory: cronSession.workingDirectory,
    taskFolder,
    isHeartbeat: Boolean(ctx?.heartbeatTask),
    isMailForward: Boolean(mailForward),
    optInPersonalSkillIds,
    allowedConnectorIds,
    deniedToolNames,
    sourceChatContextReadOnly,
  });

  // 常设刷新（metadata.artifactRefresh）：跑前建快照记基线；非刷新任务返回 undefined 零扰动
  // N-CRON-RUN-LEDGER-VISIBLE：单次运行成本计量（maxRunBudget 有值时计量器兼任预算闸，见 cronRunCostMeter 头注）。
  const costMeter = createCronRunCostMeterForExecution(definition.maxRunBudget, executionId);
  warnIfBudgetCapCannotTrigger(definition, cronSession.modelConfig);
  const artifactRefresh = beginArtifactRefresh(definition);
  const observeChatName = eventReplyTargets?.find((target) => target.chatName?.trim())?.chatName;
  // 观察档（N-TRIGGER-OBSERVE-MODE）：本会话的对外副作用调用由 ToolExecutor 拦下记 would_act。
  const leaveObserveMode = enterObserveModeForCronRun(definition, cronSession.id, executionId, undefined, {
    // 可读会话位：本批事件带的群名。
    chatName: observeChatName,
    accountName: eventReplyAccountName,
  });
  const terminal = trackCronTerminalVerdict(cronSession.id);
  const effectiveTimeoutMs = effectiveCronAgentTimeoutMs(timeout);
  try {
    try {
      // 事件触发时通道载荷只以 untrusted 定界块追加在 prompt 尾部，并给该条
      // 用户消息标 memoryTainted（跳过自动记忆写）。调度触发的 run 字节不变。
      const sendMessage = () => withScheduledPromptClock(timeZone, (clock) => orchestrator.sendMessage(
        buildCronAgentPrompt(action.prompt, previousSnapshot, snapshotTrackingEnabled, clock.now, action.urgencyCriteria, action.notifyWhen,
          clock.timeZone, action.allowedPersonalSkillIds, sourceChatContext)
          + (untrustedSuffix ? `\n\n${untrustedSuffix}` : ''),
        undefined,
        {
          ...agentRunOptions,
          // Only the stored prompt can supply phrases. Snapshots and event payloads are model input.
          ...(!mailForward && !ctx?.heartbeatTask && cronRunPreapproval(action, definition.metadata)),
          // The mailbox automation prompt is host-generated and cannot supply initiating text.
          ...(mailForward && { initiatingUserText: null }),
        },
        hasUntrustedData ? { memoryTainted: true } : undefined,
      ));
      const run = () => runWithCronJobBudget(definition.maxRunBudget, () => runWithCronAgentTimeout(
        effectiveTimeoutMs, () => orchestrator.cancel('time-limit'), () => costMeter.run(sendMessage),
      ));
      result = await (definition.schedule.type !== 'event' && getCronAutomationType(definition, action) === 'cron'
        ? withTrackedAutomationRun(tm, cronSession.id, definition.id, run)
        : run());
      const unattendedTimeout = (await import('../agent/unattendedApprovalTerminal')).takeUnattendedApprovalTimeout(cronSession.id);
      if (unattendedTimeout) throw new Error(unattendedTimeout);

      lastAssistantMessage = [...orchestrator.getMessages()].reverse().find((message) => message.role === 'assistant');
      finalAssistantText = lastAssistantMessage?.content.trim() ?? '';
      if (lastAssistantMessage && !action.roleId && action.prompt.startsWith('请汇总我从昨晚到现在的未读邮件、即时消息和日历变动，给我一份晨间分诊。')) {
        const aligned = alignTriageSummary(finalAssistantText);
        if (aligned !== finalAssistantText) {
          const { getSessionManager } = await import('../services/infra/sessionManager');
          await getSessionManager().addMessageToSession(cronSession.id, { ...lastAssistantMessage, content: aligned });
          finalAssistantText = aligned;
        }
      }
      if (sourceChatUnavailable && !hasSourceChatUnavailableNotice(finalAssistantText, action.prompt)) {
        try {
          const { getSessionManager } = await import('../services/infra/sessionManager');
          const noticeMessage: Message = {
            id: `cron-source-chat-unavailable-${executionId || cronSession.id}`,
            role: 'system',
            content: sourceChatUnavailableNoticeFor(action.prompt),
            timestamp: Date.now(),
            metadata: { cronSourceChatUnavailable: true } satisfies SystemEventMessageMetadata,
          };
          await getSessionManager().addMessageToSession(cronSession.id, noticeMessage);
          tm.emitAgentEventForSession(cronSession.id, { type: 'message', data: noticeMessage });
        } catch (noticeError) {
          logger.warn('Failed to persist source-chat unavailable notice into cron session', {
            jobId: definition.id,
            sessionId: cronSession.id,
            error: noticeError instanceof Error ? noticeError.message : String(noticeError),
          });
        }
      }
      const snapshotToPersist = snapshotTrackingEnabled ? finalAssistantText.match(CRON_AGENT_SNAPSHOT.TAG_PATTERN)?.[1]?.trim() : undefined;
      // 只认标记：解析不到就保留上一次的值。拿整段回答顶替会把叙述性文字
      // 当成状态存下来，下一轮再原样注回提示词。
      if (snapshotToPersist) {
        const boundedSnapshot = truncateUtf8Snapshot(snapshotToPersist);
        if (boundedSnapshot.truncated) {
          console.warn(
            `[CronService] Agent snapshot exceeded ${CRON_AGENT_SNAPSHOT.MAX_BYTES} UTF-8 bytes; truncated`,
          );
        }
        const latestDefinition = host.loadJob(definition.id);
        const latestAction = latestDefinition?.action.type === 'agent'
          ? latestDefinition.action
          : action;
        await host.updateJob(definition.id, {
          action: {
            ...latestAction,
            context: {
              ...latestAction.context,
              [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: boundedSnapshot.value,
            },
          },
        });
      }

      if (action.libraryProjectId) {
        try {
          const { getLibraryService } = await import('../services/library/libraryService');
          const readableText = readableCronRunText(finalAssistantText);
          if (readableText) {
            getLibraryService().archiveText({
              projectId: action.libraryProjectId,
              title: definition.name,
              text: readableText,
              tags: [FINAL_DELIVERABLE_LIBRARY_TAG],
              sourceSessionId: cronSession.id,
              sourceRoleId: action.roleId,
            });
            console.error(`[CronService] agent 产出已归档到资料库 project=${action.libraryProjectId}`);
          }
        } catch (archiveError) {
          // 归档是增量能力，失败不拖垮任务（fail-loud 日志，不中断）
          console.warn('[CronService] agent 产出归档失败（任务本身已完成）', archiveError);
        }
      }
    } catch (error) {
      runFailed = true;
      takeUnattendedApprovalDenials(cronSession.id);
      runError = ((code: string | undefined) => code ? new Error(code) : error)((await import('../agent/unattendedApprovalTerminal')).takeUnattendedApprovalTimeout(cronSession.id));
      try {
        const lastAssistant = [...orchestrator.getMessages()].reverse().find((message) => message.role === 'assistant');
        finalAssistantText = lastAssistant?.content.trim() ?? '';
      } catch (messageReadError) {
        console.warn('[CronService] Failed to read partial agent conclusion after cron run failure', messageReadError);
      }
    }
    // N-CRON-RUN-COMPLETED-BUT-DENIED：被拒且无产出的运行不能顶着绿色「成功」。
    // 必须在放运行时资源前扫——getMessages() 随会话清理一起没；失败路径也照扫
    // （下面 runFailed 会 throw，标记随之丢弃，扫描零副作用）。
    try {
      runMessages = orchestrator.getMessages();
      artifactContext = {
        messages: runMessages,
        workingDirectory: cronSession.workingDirectory,
        ...(mailForward?.inputFiles ? { inputFiles: mailForward.inputFiles } : {}),
      };
      permissionDenied = deriveCronPermissionDenied(
        artifactContext.messages,
        filterReadOnlyCronArtifacts(parseCronRunDigest(finalAssistantText), artifactContext).artifacts.length > 0,
      );
      mailSyncFailed = cronRunReadStaleMail(artifactContext.messages);
    } catch (deniedScanError) {
      console.warn('[CronService] Failed to scan permission-denied tool results after cron run', deniedScanError);
    }
    try {
      await recordCronConnectorLost(definition, scanLostMcpConnectors(orchestrator.getMessages()), () => Date.now());
    } catch (lostScanError) {
      console.warn('[CronService] Failed to scan connector-lost tool results after cron run', lostScanError);
    }
  } finally {
    try {
      leaveEventReply?.();
      leaveObserveMode();
      // 终态事件的落库是异步的。先等它写完，再放运行时资源，避免清理把还没落定的终态盖掉。
      await tm.whenAgentEventsSettled(cronSession.id);
      tm.releaseSettledSession(cronSession.id);
    } finally {
      terminal.release();
    }
  }

  let leftNoResult = !runFailed && !finalAssistantText.trim() && await cronRunLeftNoResult(runMessages);

  // runFailed 已知即结算常设刷新：成功走校验+留版（有标注则清），失败回滚快照并标注。
  // loadJob 重读当前定义：标注底稿用最新 metadata，不回退跑中保存的指令/节奏修改。
  if (artifactRefresh) await finishArtifactRefresh(artifactRefresh, { runFailed, leftNoResult, error: runError, updateJob: (u) => host.updateJob(definition.id, u), loadJob: () => host.loadJob(definition.id) });

  let mailboxDigestResult: Awaited<ReturnType<typeof finalizeMailboxDigestRun>>['runResult'] | undefined;
  if (!runFailed && mailboxDigestRun) {
    const finalizedDigest = await finalizeMailboxDigestRun(mailboxDigestRun, finalAssistantText, {
      executionId,
      sessionId: cronSession.id,
      lastAssistantMessage,
    });
    finalAssistantText = finalizedDigest.finalAssistantText;
    mailboxDigestResult = finalizedDigest.runResult;
  }

  // Saved jobs never pick up a newer template, so a missing line-start unread
  // notice is copied here. The model text itself is left in place.
  if (!runFailed) {
    const mirrored = mirrorUnreadSourceLines(finalAssistantText);
    if (mirrored.text !== finalAssistantText) {
      finalAssistantText = mirrored.text;
      const persistedMessage: Message = lastAssistantMessage
        ? { ...lastAssistantMessage, content: finalAssistantText }
        : {
            id: `mailbox-digest-${executionId ?? cronSession.id}`,
            role: 'assistant',
            content: finalAssistantText,
            timestamp: Date.now(),
          };
      const bodySources = mirrored.added.body.join(',') || '-';
      const summarySources = mirrored.added.summary.join(',') || '-';
      const mirroredLine = `unread-source-lines mirrored job=${definition.id} body=${bodySources} summary=${summarySources}`;
      try {
        const { getSessionManager } = await import('../services/infra/sessionManager');
        await getSessionManager().addMessageToSession(cronSession.id, persistedMessage);
        logger.info(mirroredLine);
      } catch (error) {
        const cause = error instanceof Error ? error.name : typeof error;
        logger.warn(`${mirroredLine} persist=failed cause=${cause}`);
      }
    }
  }

  leftNoResult &&= !finalAssistantText.trim(); // 邮箱汇总由宿主补写正文的，算有结果
  if (leftNoResult) logger.warn('Cron run ended without any reply or change', { jobId: definition.id, executionId, sessionId: cronSession.id });

  const appendRoleReceipt = async (notDone: boolean) => {
    if (!action.roleId) return;
    try {
      const { expertThreadSessionId } = await appendCronAgentExpertThreadReceipt({
        definition,
        roleId: action.roleId,
        cronSessionId: cronSession.id,
        executionId,
        startedAt: runStartedAt,
        succeeded: !runFailed && !leftNoResult,
        notDone,
        finalAssistantText,
        error: runError,
        automationType: getCronAutomationType(definition),
        // 一封转交邮件的文件夹只属于那次任务：专家的常驻线程不在那里安家。
        useQuickChats: Boolean(mailForward),
        workingDirectory: mailForward ? undefined : cronSession.workingDirectory,
      });
      logger.info('Named-agent cron receipt saved', { executionId, cronSessionId: cronSession.id, expertThreadSessionId });
    } catch (receiptError) {
      console.warn(
        `[CronService] Failed to append named-agent cron receipt; cron result preserved `
        + `(job=${definition.id}, role=${action.roleId}, cronSession=${cronSession.id})`,
        receiptError,
      );
    }
  };
  if (runFailed) {
    await appendRoleReceipt(false);
    // 失败也把 cron 会话带出去（挂在 error 上）：失败告警（去重+冷却后）要能
    // 点击跳到这个半成品会话，执行台账也能关联到它。成功路径走 result.sessionId。
    if (runError instanceof Error && !('cronSessionId' in runError)) {
      (runError as Error & { cronSessionId?: string }).cronSessionId = cronSession.id;
    }
    attachCronRunCost(runError, costMeter, cronSession.modelConfig);
    throw runError;
  }

  // 安静轮判定单点：hasAlert 走 cronAgentRunHasAlert——gated（external-watch/
  // notifyWhen）任务只认 <cron_alert>；仅 urgencyCriteria 的任务只认显式
  // can_wait/fyi 头；其余恒有警报。失败路径在上面已 throw，到这里必是成功轮。
  const hasAlert = cronAgentRunHasAlert(action, { isExternalWatch, finalAssistantText }) && !cronMailSyncHoldsAlert(action, mailSyncFailed, isExternalWatch);

  // 无新料的监听轮不投递（FB-239）：skipped 判定必须先于推送，
  // 否则安静轮照样把「没有更新」推到通道，跟 skipped 语义无进收件箱自相矛盾。
  // notifyWhen 未满足的安静轮同样不投递（N-CRON-RESTATE-HUMAN-WHEN，判定+留痕
  // 在 cronFailurePolicy.cronNotifyQuietRound）：执行仍 completed、仍进历史与收件箱。
  const quietWatchRound = isExternalWatch && !hasAlert;
  const notifyQuietRound = cronNotifyQuietRound(action, hasAlert, definition.id);
  // 无新料的监听运行整成 skipped 形状：复用 isSkippedResult 门，
  // 让它不进待过目收件箱、不写会话回流（快照已在上面照常写回）。
  // 结果组装（digest + 紧急档位 N-CRON-INBOX-URGENCY-TIER）在 cronNormalizers：
  // cronService 贴 max-lines 线，档位优先读摘要头部行、无摘要块读正文头部。
  // notifyQuietRound 只打 notifySuppressed 标记（通知门），不进 skipped 形状。
  const actionResult = applyCronSourceChatUnavailableGate(
    applyCronMailSyncGate(buildCronAgentActionResult(action, result, cronSession.id, finalAssistantText, quietWatchRound, notifyQuietRound, permissionDenied, artifactContext), mailSyncFailed, action.prompt, definition.id),
    sourceChatUnavailable,
    action.prompt,
    definition.id,
  );
  // 运行完成不代表请求已完成。回执与历史共用归一化后的摘要，保留原有运行状态。
  // 回执与运行记录、推送同用 isIncompleteCronResult：被拒且无产出（permissionDenied）也写未完成。
  await appendRoleReceipt(isIncompleteCronResult(actionResult));

  if (!quietWatchRound && !notifyQuietRound) {
    const mailPushText = mailSyncFailed ? withCronMailSyncPushNotice(finalAssistantText, action, mailSyncFailed) : finalAssistantText;
    const pushText = sourceChatUnavailable ? withCronSourceChatUnavailablePushNotice(mailPushText, action) : mailPushText;
    const incomplete = leftNoResult || isIncompleteCronResult(actionResult);
    await host.deliverCronResult(definition, pushText || result, executionId, incomplete ? { incomplete } : undefined);
  } else {
    // 不投递，但配了推送目标时在运行记录里留一条「为什么没推」（N-FIX-CRON-RESULT-PUSH-SILENT-SKIP）。
    await host.deliverCronResult(definition, undefined, executionId, { skip: quietWatchRound ? 'quiet-watch-round' : 'notify-quiet-round' });
  }

  // 在 buildCronAgentActionResult 成功后再取走拒绝记录，避免组装抛错时丢失内存台账。
  const unattendedApprovalDenials = takeUnattendedApprovalDenials(cronSession.id);
  const hasSuccessfulToolStep = (artifactContext?.messages ?? []).some(
    (msg) => msg.role === 'tool' && (msg.toolResults ?? []).some((res) => res.success),
  );
  const resolvedPermissionDenied = actionResult.permissionDenied && unattendedApprovalDenials.length > 0 && hasSuccessfulToolStep && finalAssistantText.trim()
    ? { ...actionResult.permissionDenied, partialReport: true }
    : actionResult.permissionDenied;
  // 事件 run：模型逐事件陈述的 act/ignore + 理由带出去，供决策台账结算（cronEventDecisions）。
  const eventDecisions = eventPayloadBlock === undefined ? [] : parseStatedEventDecisions(finalAssistantText);
  // N-CRON-RUN-LEDGER-VISIBLE：本地运行实测成本（scoped 计量器读数）；失败路径已挂在 error 上。
  const costUsd = costMeter.getCostUsd();
  const maxRunBudget = typeof definition.maxRunBudget === 'number' && definition.maxRunBudget > 0
    ? definition.maxRunBudget
    : undefined;
  const continuationScope: CronApprovalContinuationScope | undefined = unattendedApprovalDenials.length > 0
    ? {
        jobId: definition.id,
        jobName: definition.name,
        prompt: action.prompt,
        ...(action.roleId ? { roleId: action.roleId } : {}),
        ...(cronSession.workingDirectory ? { workingDirectory: cronSession.workingDirectory } : {}),
        ...(taskFolder ? { taskFolder } : {}),
        ...(optInPersonalSkillIds && optInPersonalSkillIds.length > 0 ? { optInPersonalSkillIds } : {}),
        ...(allowedConnectorIds?.length ? { allowedConnectorIds } : {}),
        ...(agentRunOptions.allowedToolNames ? { allowedToolNames: [...agentRunOptions.allowedToolNames] } : {}),
        ...(deniedToolNames?.length ? { deniedToolNames } : {}),
        ...(isCronObserveMode(definition)
          ? { observeMode: { enabled: true, ...(observeChatName ? { chatName: observeChatName } : {}), ...(eventReplyAccountName ? { accountName: eventReplyAccountName } : {}) } }
          : {}),
        ...(eventReplyAccountId && eventReplyTargets?.length
          ? { eventReply: { accountId: eventReplyAccountId, targets: eventReplyTargets } }
          : {}),
        ...(timeZone ? { timeZone } : {}),
        ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
        ...(maxRunBudget !== undefined
          ? {
              maxRunBudget,
              remainingBudgetUsd: Math.max(0, Math.round((maxRunBudget - costUsd) * 1e6) / 1e6),
            }
          : {}),
        ...(sourceChatContextReadOnly ? { sourceChatContextReadOnly: true } : {}),
        ...(ctx?.heartbeatTask ? { isHeartbeat: true } : {}),
        ...(mailForward ? { isMailForward: true } : {}),
      }
    : undefined;
  return {
    ...actionResult,
    ...(terminal.verdict.notDone && actionResult.digest?.notDone ? { [CRON_NOT_DONE]: true } : {}),
    ...(leftNoResult ? { digest: { artifacts: [], ...actionResult.digest, notDone: true as const } } : {}),
    ...(sourceChatContextReadOnly ? { sourceChatContextReadOnly: true } : {}),
    ...(mailboxDigestResult ? { mailboxDigest: mailboxDigestResult } : {}),
    ...(resolvedPermissionDenied ? { permissionDenied: resolvedPermissionDenied } : {}),
    ...(unattendedApprovalDenials.length > 0 ? { unattendedApprovalDenials } : {}),
    ...(unattendedApprovalDenials.length > 0 && finalAssistantText.trim() ? { originalSummary: finalAssistantText.trim() } : {}),
    ...(continuationScope ? { continuationScope } : {}),
    ...(eventDecisions.length > 0 ? { eventDecisions } : {}),
    ...(costUsd > 0 ? { costUsd } : cronFlatFeeForModel(cronSession.modelConfig, costUsd) ? { flatFee: true as const } : {}),
  };
}
