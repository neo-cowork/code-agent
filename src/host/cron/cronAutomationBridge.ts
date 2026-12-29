// ============================================================================
// Cron Automation Bridge — 把 cron / heartbeat 定时任务接入会话级自动化闭环
// ----------------------------------------------------------------------------
// 这些桥接逻辑原先内联在 cronService 里，抽出来保持 cronService 在 god-file 阈值下。
// 纯函数 + 显式依赖（resolveRuntime）便于独立测试；行为与原内联实现完全一致。
// ============================================================================

import type {
  CronJobAction,
  CronJobDefinition,
  CronJobExecution,
  CronScheduleConfig,
} from '../../shared/contract/cron';
import { getSessionAutomationService } from '../services/sessionAutomation';
import type {
  CronUrgency,
  SessionAutomationConfig,
  SessionAutomationNextStageConfig,
  SessionAutomationStatus,
  SessionAutomationType,
} from '../../shared/contract/sessionAutomation';
import { truncateSummaryAtBoundary } from '../../shared/truncateSummary';
import { isCronUrgency } from '../../shared/cronUrgency';
import { hasCronRunResult, isIncompleteCronResult, readCronDigestReason } from '../../shared/cronRunDigest';
import {
  isReplayableUnattendedDenial,
  readUnattendedApprovalDenials,
} from '../../shared/cronDeniedApprovalReplay';
import { readCronPermissionDenied } from './cronNormalizers';
import {
  cronPermissionDeniedRunSentence,
  isCronPermissionDeniedMarker,
} from '../../shared/cronPermissionDenied';
import { cronSourceSessionIdFromDefinition } from '../../shared/cronWriteScope';
import { resolveCronArtifactsForReview } from '../../shared/cronArtifactPath';
import { formatCronExpressionLabel, humanizeEverySchedule } from '../../shared/cronHumanize';
import { formatCronTimeZoneSuffix } from '../../shared/cronTimeZone';
import { parseCronLoginWallStop } from '../../shared/utils/browserLoginWall';
import { isCronJobLoginWallPaused, isCronJobRunnable } from '../../shared/utils/cronLoginWallPause';
import { cronJobBoundRoleId } from '../../shared/cronRoleBinding';
import { CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR } from '../../shared/constants/cronErrors';
import { CRON_CLOUD_RUN_CANCELLED_SUMMARY } from '../../shared/i18n/cronCloudRunCancelled';
import { CRON_RUN_INCOMPLETE_HEADING, CRON_RUN_INCOMPLETE_SUMMARY } from '../../shared/i18n/cronRunIncomplete';
import { getHostUiLocale, type HostUiLocale } from '../config/hostUiLocale';
import { sessionAutomationNoticeCopy } from '../../shared/i18n/sessionAutomationNotice';
import { redactCommandSecrets } from '../security/secretRedaction';
import { cronProjectTrustFailureText } from './cronFailureNoticeCopy';
import { stripCronModelHttpStatus } from '../../shared/utils/cronFailureClassification';
import { getDatabase } from '../services/core/databaseService';
import { isReadOnlySourceChatCronRoutine } from './cronSourceChatContext';

/**
 * 解析定时任务对应的「运行时定义」（带最新 nextRunAt）。
 * cronService 注入：从内存 job 表取实时调度状态，取不到回退到原始 definition。
 */
export type ResolveRuntimeDefinition = (definition: CronJobDefinition) => CronJobDefinition;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRunSessionWorkingDirectory(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  try {
    const session = getDatabase().getSession?.(sessionId);
    const cwd = session?.workingDirectory;
    return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined;
  } catch {
    return undefined;
  }
}

function readCronReviewSummaryLine(summary: string | undefined): string | undefined {
  if (!summary) return undefined;
  const line = summary.split(/\r?\n/, 1)[0].trim();
  return line ? truncateSummaryAtBoundary(line, 120) : undefined;
}

const triageLabels = new Map<string, CronUrgency>([
  ['今日必办', 'must_today'], ['可以稍后', 'can_wait'], ['仅供参考', 'fyi'],
  ['must do today', 'must_today'], ['can wait', 'can_wait'], ['fyi', 'fyi'],
]);

function readReviewTriage(summary: string | undefined, urgency: CronUrgency | undefined) {
  if (!summary || !urgency) return undefined;
  const items: Array<{ urgency: CronUrgency; text: string }> = [];
  const notes: string[] = [];
  for (const line of summary.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:[-*]\s+)?([^:：]{1,24})[:：]\s*(.+)$/);
    const tier = match && triageLabels.get(match[1].trim().toLowerCase());
    if (tier && match[2].trim()) items.push({ urgency: tier, text: match[2].trim() });
    else if (line.trim()) notes.push(line);
  }
  // Never hide the run-level urgency when a model returns contradictory labels.
  if (items.length < 2 || !items.some(item => item.urgency === urgency)) return undefined;
  return { items, ...(notes.length ? { notes: notes.join('\n') } : {}) };
}

function readCronReviewDigest(
  value: unknown,
  urgency: CronUrgency | undefined,
  cwd: string | undefined,
): NonNullable<SessionAutomationConfig['pendingReview']>['digest'] | undefined {
  if (!isRecord(value) || !Array.isArray(value.artifacts)) return undefined;
  const summaryText = readCronDigestReason(value);
  const summaryLine = readCronReviewSummaryLine(summaryText);
  const triage = readReviewTriage(summaryText, urgency);
  const artifacts = resolveCronArtifactsForReview(value.artifacts, cwd);
  if (artifacts.length === 0 && !summaryLine && value.notDone !== true) return undefined;
  return {
    artifactCount: artifacts.length > 0 ? artifacts.length : value.artifacts.length,
    ...(triage ? { triage } : {}),
    ...(summaryLine ? { summaryLine } : {}),
    ...(summaryText && summaryText !== summaryLine ? { summaryText } : {}),
    ...(value.notDone === true ? { notDone: true } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
  };
}

/**
 * 源会话 id；面板/API 创建的任务没有源会话，返回 undefined。
 * 桥接层对 undefined 一律按 null 记录（automation 生命周期与待过目照常，
 * 仅跳过会话回流消息——writeAutomationMessage 对空 sourceSessionId 有守卫）。
 */
export function readCronSourceSessionId(
  definition: CronJobDefinition,
  action: CronJobAction = definition.action,
): string | undefined {
  // 判定唯一真源在 shared/cronWriteScope（renderer 写授权面板要按同一规则找来源会话）。
  return cronSourceSessionIdFromDefinition(definition, action);
}

export function getCronAutomationType(
  definition: CronJobDefinition,
  action: CronJobAction = definition.action,
): SessionAutomationType {
  if (action.type === 'agent' && action.context?.externalWatch) return 'external_event';
  return action.type === 'agent' && action.context?.heartbeatTask ? 'heartbeat' : 'cron';
}

function readAutomationNextStage(value: unknown): SessionAutomationNextStageConfig | undefined {
  if (!isRecord(value)) return undefined;
  const prompt = typeof value.prompt === 'string' && value.prompt.trim() ? value.prompt.trim() : undefined;
  const goal = typeof value.goal === 'string' && value.goal.trim() ? value.goal.trim() : undefined;
  const title = typeof value.title === 'string' && value.title.trim() ? value.title.trim() : undefined;
  if (!prompt && !goal && !title) return undefined;
  return {
    ...(prompt ? { prompt } : {}),
    ...(goal ? { goal } : {}),
    ...(title ? { title } : {}),
  };
}

export function buildCronAutomationConfig(definition: CronJobDefinition): SessionAutomationConfig {
  const handoffPrompt =
    typeof definition.metadata?.handoffPrompt === 'string' && definition.metadata.handoffPrompt.trim()
      ? definition.metadata.handoffPrompt.trim()
      : undefined;
  const nextStage = readAutomationNextStage(definition.metadata?.nextStage);
  const roleId = cronJobBoundRoleId(definition);
  return {
    createdVia: typeof definition.metadata?.createdVia === 'string' ? definition.metadata.createdVia : 'cron',
    runsOn: definition.runsOn,
    sourceMessageId: typeof definition.metadata?.sourceMessageId === 'string' ? definition.metadata.sourceMessageId : undefined,
    scheduleType: definition.scheduleType,
    actionType: definition.action.type,
    ...(roleId ? { roleId } : {}),
    ...(handoffPrompt ? { handoffPrompt } : {}),
    ...(nextStage ? { nextStage } : {}),
  };
}

/** 写进 cadence_label 的频率文案：按调用那一刻的界面语言生成（默认读 ui.language）。 */
export function formatCronScheduleLabel(
  schedule: CronScheduleConfig,
  locale: HostUiLocale = getHostUiLocale(),
): string {
  const copy = sessionAutomationNoticeCopy[locale];
  switch (schedule.type) {
    case 'every':
      return humanizeEverySchedule(schedule.interval, schedule.unit, locale);
    case 'at': {
      const ts = typeof schedule.datetime === 'number' ? schedule.datetime : Date.parse(String(schedule.datetime));
      return Number.isFinite(ts)
        ? new Date(ts).toLocaleString(copy.dateLocale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        : copy.cadenceOnce;
    }
    case 'cron': {
      const label = formatCronExpressionLabel(schedule.expression, schedule.timezone, locale);
      // Complex-expression fallbacks already include the configured zone.
      if (schedule.timezone && label.endsWith(` · ${schedule.timezone}`)) return label;
      return formatCronTimeZoneSuffix(label, schedule.timezone, locale);
    }
    default:
      return copy.cadenceAsConfigured;
  }
}

/** 无新料的 external_event 运行整成 skipped 形状（见 cronService.ts executeAction）。 */
export function isSkippedResult(result: unknown): boolean {
  return isRecord(result) && result.skipped === true;
}

export async function recordCronAutomationCreated(
  definition: CronJobDefinition,
  resolveRuntime: ResolveRuntimeDefinition,
): Promise<void> {
  const sourceSessionId = readCronSourceSessionId(definition) ?? null;
  try {
    const withRuntimeState = resolveRuntime(definition);
    await getSessionAutomationService().recordCreated({
      id: `${getCronAutomationType(definition)}:${definition.id}`,
      sourceSessionId,
      type: getCronAutomationType(definition),
      status: isCronJobRunnable(definition) ? 'active' : 'paused',
      title: definition.name,
      cadenceLabel: formatCronScheduleLabel(definition.schedule),
      nextRunAt: withRuntimeState.nextRunAt,
      sourceRefId: definition.id,
      config: buildCronAutomationConfig(definition),
    });
  } catch (error) {
    console.error('[CronService] Failed to record automation creation:', error);
  }
}

export function syncCronAutomationFromJob(
  definition: CronJobDefinition,
  resolveRuntime: ResolveRuntimeDefinition,
): void {
  const sourceSessionId = readCronSourceSessionId(definition) ?? null;
  try {
    const withRuntimeState = resolveRuntime(definition);
    getSessionAutomationService().upsert({
      id: `${getCronAutomationType(definition)}:${definition.id}`,
      sourceSessionId,
      type: getCronAutomationType(definition),
      status: isCronJobRunnable(definition) ? 'active' : 'paused',
      title: definition.name,
      cadenceLabel: formatCronScheduleLabel(definition.schedule),
      nextRunAt: withRuntimeState.nextRunAt,
      sourceRefId: definition.id,
      config: buildCronAutomationConfig(definition),
    });
  } catch (error) {
    console.error('[CronService] Failed to sync automation from job:', error);
  }
}

export async function recordCronAutomationArchived(definition: CronJobDefinition): Promise<void> {
  const sourceSessionId = readCronSourceSessionId(definition) ?? null;
  try {
    const service = getSessionAutomationService();
    if (!service.getBySourceRef(getCronAutomationType(definition), definition.id)) {
      service.upsert({
        id: `${getCronAutomationType(definition)}:${definition.id}`,
        sourceSessionId,
        type: getCronAutomationType(definition),
        status: 'active',
        title: definition.name,
        cadenceLabel: formatCronScheduleLabel(definition.schedule),
        sourceRefId: definition.id,
        config: buildCronAutomationConfig(definition),
      });
    }
    await service.recordEvent({
      type: getCronAutomationType(definition),
      sourceRefId: definition.id,
      event: 'cancelled',
      status: 'cancelled',
      summary: sessionAutomationNoticeCopy[getHostUiLocale()].cronDeleted,
      eventId: `cancelled:${definition.id}`,
    });
  } catch (error) {
    console.error('[CronService] Failed to archive automation:', error);
  }
}

/** 本地日历日 YYYY-MM-DD：连接器失联收件箱的同日去重键与摘要有效期都按它算。 */
export function localDayKey(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function carryConnectorLost(
  previous: { days: Record<string, string>; summary?: string; summaryDay?: string } | undefined,
  executionAtMs: number,
): { connectorLost?: { days: Record<string, string>; summary?: string; summaryDay?: string } } {
  if (!previous) return {};
  const sameDay = previous.summaryDay === localDayKey(executionAtMs);
  return { connectorLost: { days: previous.days, ...(sameDay && previous.summary ? { summary: previous.summary, summaryDay: previous.summaryDay } : {}) } };
}

function resolveNextRunAt(
  withRuntimeState: CronJobDefinition,
): number | undefined {
  if (withRuntimeState.nextRunAt !== undefined) return withRuntimeState.nextRunAt;
  if (withRuntimeState.runsOn !== 'cloud' || !withRuntimeState.enabled || withRuntimeState.schedule.type !== 'at') {
    return undefined;
  }
  const ts = new Date(withRuntimeState.schedule.datetime).getTime();
  return Number.isFinite(ts) && ts > Date.now() ? ts : undefined;
}

export async function recordCronAutomationExecution(
  definition: CronJobDefinition,
  execution: CronJobExecution,
  resolveRuntime: ResolveRuntimeDefinition,
  manualCloudRun = false,
): Promise<void> {
  const sourceSessionId = readCronSourceSessionId(definition) ?? null;
  try {
    const service = getSessionAutomationService();
    const noticeCopy = sessionAutomationNoticeCopy[getHostUiLocale()];
    const withRuntimeState = resolveRuntime(definition);
    const nextRunAt = manualCloudRun ? resolveNextRunAt(withRuntimeState) : withRuntimeState.nextRunAt;
    const existing = service.getBySourceRef(getCronAutomationType(definition), definition.id);
    if (!existing) {
      service.upsert({
        id: `${getCronAutomationType(definition)}:${definition.id}`,
        sourceSessionId,
        type: getCronAutomationType(definition),
        status: isCronJobRunnable(withRuntimeState) ? 'active' : 'paused',
        title: definition.name,
        cadenceLabel: formatCronScheduleLabel(definition.schedule),
        nextRunAt,
        sourceRefId: definition.id,
        config: buildCronAutomationConfig(definition),
      });
    }
    const hasResult = hasCronRunResult(execution.status);
    const skipped = hasResult && isSkippedResult(execution.result);
    const cancelled = execution.status === 'cancelled';
    const failed = execution.status === 'failed' || execution.status === 'interrupted';
    const operatorCancelled = execution.error === CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR;
    const loginWall = parseCronLoginWallStop(execution.error);
    const event = skipped ? 'skipped' : cancelled ? 'cancelled' : failed ? 'failed' : 'completed';
    const eventStatus: SessionAutomationStatus = skipped
      ? 'skipped'
      : cancelled
        ? 'cancelled'
        : failed
          ? 'failed'
          : 'completed';
    const keepActive = isCronJobRunnable(withRuntimeState) && (withRuntimeState.scheduleType !== 'at' || manualCloudRun);
    // 成功且有结果会话的 agent 运行进入「待过目」：一次性任务状态落 pending_review；
    // recurring 记录保持 active，用 config.pendingReview 标记最近一次待审运行。
    const reviewable = !skipped && hasResult
      && (definition.action.type === 'agent' || definition.action.type === 'demonstration') && Boolean(execution.sessionId);
    // 紧急档位透传（N-CRON-INBOX-URGENCY-TIER）：agent 结果由 cronService 带上 urgency/
    // urgencyRaw；非 agent 结果与老记录没有这两个字段，收件箱按 fyi 呈现。
    const resultRecord = isRecord(execution.result) ? execution.result : undefined;
    const urgencyValue = resultRecord?.urgency;
    const urgency = isCronUrgency(urgencyValue) ? urgencyValue : undefined;
    const urgencyRaw = typeof resultRecord?.urgencyRaw === 'string' ? resultRecord.urgencyRaw : undefined;
    const digest = readCronReviewDigest(
      resultRecord?.digest,
      urgency,
      readRunSessionWorkingDirectory(execution.sessionId),
    );
    // 需处理标记透传（N-CRON-RUN-COMPLETED-BUT-DENIED）：agent 结果由 cronAgentAction
    // 扫工具结果打上；收件箱据此把「成功」卡片换成琥珀色「需处理」。
    const permissionDenied = readCronPermissionDenied(execution.result);
    const cloudPermissionDenied = eventStatus === 'completed' && !operatorCancelled
      && (execution.runsOn ?? definition.runsOn) === 'cloud'
      && isCronPermissionDeniedMarker(resultRecord?.permissionDenied)
      ? resultRecord.permissionDenied
      : undefined;
    const cloudDeniedLocale = cloudPermissionDenied ? getHostUiLocale() : undefined;
    const cloudDeniedSummary = cloudPermissionDenied && cloudDeniedLocale
      ? cronPermissionDeniedRunSentence(cloudPermissionDenied, cloudDeniedLocale, 'cloud')
      : undefined;
    const incompleteLocale = eventStatus === 'completed' && !operatorCancelled
      && definition.runsOn !== 'cloud' && isIncompleteCronResult(execution.result)
      ? getHostUiLocale()
      : undefined;
    const incompleteHeadingLocale = cloudDeniedLocale ?? incompleteLocale;
    // 回流到源会话的原因是模型写的：过与被拒步骤摘要同一套脱敏再写进消息。
    const incompleteSummary = incompleteLocale
      ? [CRON_RUN_INCOMPLETE_SUMMARY[incompleteLocale], redactCommandSecrets(readCronDigestReason(resultRecord?.digest) ?? '')]
        .filter(Boolean).join(' ')
      : undefined;
    const replayableDenials = readUnattendedApprovalDenials(execution.result)
      .filter(isReplayableUnattendedDenial);
    const recordStatus: SessionAutomationStatus = keepActive
      ? 'active'
      : cancelled || isCronJobLoginWallPaused(withRuntimeState)
        ? 'paused'
        : reviewable
          ? 'pending_review'
          : eventStatus;
    const skipSourceSessionMessage = isReadOnlySourceChatCronRoutine(definition, resultRecord);
    await service.recordEvent({
      type: getCronAutomationType(definition),
      sourceRefId: definition.id,
      event,
      status: eventStatus,
      recordStatus,
      ...(skipSourceSessionMessage ? { skipSourceSessionMessage: true } : {}),
      ...(reviewable
        ? { configPatch: { pendingReview: {
          resultSessionId: execution.sessionId,
          at: execution.completedAt ?? Date.now(),
          ...(urgency ? { urgency } : {}),
          ...(urgencyRaw ? { urgencyRaw } : {}),
          ...(digest ? { digest } : {}),
          ...(permissionDenied ? { permissionDenied } : {}),
          ...(replayableDenials.length > 0 ? { executionId: execution.id, unattendedApprovalDenials: replayableDenials } : {}),
          mailboxFollowUpDue: existing?.config?.pendingReview?.mailboxFollowUpDue,
          // 同次运行里已写入的「连接器未登录」记录：recordEvent 只做 config 浅合并，这里整体替换 pendingReview，
          // 必须带上。days（同日去重）始终保留；summary 只在仍是写入当天时保留，之后的运行不再显示过期提示。
          ...carryConnectorLost(existing?.config?.pendingReview?.connectorLost, execution.completedAt ?? execution.startedAt ?? execution.scheduledAt),
        } } }
        : loginWall
          ? { configPatch: { loginWall: { siteOrigin: loginWall.siteOrigin, at: execution.completedAt ?? Date.now() } } }
          : {}),
      resultSessionId: execution.sessionId,
      ...(incompleteHeadingLocale ? { heading: CRON_RUN_INCOMPLETE_HEADING[incompleteHeadingLocale] + definition.name } : {}),
      summary: skipped
        ? noticeCopy.cronSkipped
        : operatorCancelled
          ? CRON_CLOUD_RUN_CANCELLED_SUMMARY[getHostUiLocale()]
          : cancelled || failed
            ? undefined
            : cloudDeniedSummary ?? incompleteSummary ?? noticeCopy.cronCompleted,
      // 回流到源会话的消息会写「错误：<这段>」：项目文件夹信任失败写人话，不写内部标记；
      // 运营方取消已在 summary 写人话，不把稳定码作为错误透传。
      error: operatorCancelled || execution.status === 'incomplete'
        ? undefined
        : cronProjectTrustFailureText(execution.error)
          ?? (execution.error === undefined ? undefined : stripCronModelHttpStatus(execution.error)),
      eventId: `execution:${execution.id}`,
      nextRunAt,
      lastRunAt: execution.completedAt,
    });
  } catch (error) {
    console.error('[CronService] Failed to record automation execution:', error);
  }
}

/**
 * 执行档切换写进自动化变更历史（N-TRIGGER-OBSERVE-MODE）：event 'action_mode_changed'，
 * configPatch 记下当前档与切换时刻。没有自动化记录时先补建（同 archived 先例）。
 * 与其它 record* 不同：这里**不吞错**——变更记不下来，切换就不能生效（调用方先记后落库）。
 */
export async function recordCronAutomationActionModeChanged(
  definition: CronJobDefinition,
  from: 'observe' | 'auto',
  to: 'observe' | 'auto',
): Promise<void> {
  const sourceSessionId = readCronSourceSessionId(definition) ?? null;
  const service = getSessionAutomationService();
  const noticeCopy = sessionAutomationNoticeCopy[getHostUiLocale()];
  const existing = service.getBySourceRef(getCronAutomationType(definition), definition.id);
  if (!existing) {
    service.upsert({
      id: `${getCronAutomationType(definition)}:${definition.id}`,
      sourceSessionId,
      type: getCronAutomationType(definition),
      status: isCronJobRunnable(definition) ? 'active' : 'paused',
      title: definition.name,
      cadenceLabel: formatCronScheduleLabel(definition.schedule),
      sourceRefId: definition.id,
      config: buildCronAutomationConfig(definition),
    });
  }
  const recorded = await service.recordEvent({
    type: getCronAutomationType(definition),
    sourceRefId: definition.id,
    event: 'action_mode_changed',
    summary: to === 'auto' ? noticeCopy.cronActionModeAuto : noticeCopy.cronActionModeObserve,
    eventId: `action_mode:${definition.id}:${definition.updatedAt}`,
    ...(existing?.lastRunAt !== undefined ? { lastRunAt: existing.lastRunAt } : {}),
    configPatch: { actionMode: to, actionModeChange: { from, to, at: definition.updatedAt } },
  });
  if (!recorded) throw new Error(`Automation record for cron job ${definition.id} is missing; action-mode change not recorded.`);
}

/**
 * 读回最近一次执行档切换（返修⑥：让「切换已记入变更历史」在详情页可见）。
 * 数据源就是 recordCronAutomationActionModeChange 写进自动化记录 config 的
 * actionModeChange；读不到（记录缺失/形状不对）返回 null，静默降级。
 */
export function readCronAutomationActionModeChange(
  definition: CronJobDefinition,
): { from: 'observe' | 'auto'; to: 'observe' | 'auto'; at: number } | null {
  try {
    const record = getSessionAutomationService()
      .getBySourceRef(getCronAutomationType(definition), definition.id);
    const change = record?.config?.actionModeChange;
    if (!change || typeof change !== 'object') return null;
    const { from, to, at } = change as Record<string, unknown>;
    if ((from !== 'observe' && from !== 'auto') || (to !== 'observe' && to !== 'auto')) return null;
    if (typeof at !== 'number') return null;
    return { from, to, at };
  } catch {
    return null;
  }
}
