import { withRoleText } from '../../security/roleTextScope';
import { usedMaterialsDuringWake, withMaterialReadTracking } from './roleMaterialPrivacy';
import { withListedSuggestions } from './roleMaterialSuggestions';
import { roleWakeWriteBackContext } from './roleWakeWriteBackContext';
import { captureLoopOwnerStamp } from '../../loop/loopOwnership';
import type { RoleWakeResult, RoleWakeTrigger } from '../../../shared/contract/roleAssets';
import { getSessionAutomationService } from '../sessionAutomation';
import type { RecordAutomationEventInput } from '../sessionAutomation/sessionAutomationService';
import { createLogger } from '../infra/logger';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { roleWakeNextStageTitle } from '../../../shared/i18n/roleWakeNextStage';
import { sessionAutomationNoticeCopy } from '../../../shared/i18n/sessionAutomationNotice';
import { UnattendedBudgetUsedUpError } from './unattendedBudgetGate';
import { roleWakeAutomationId } from '../../../shared/unattendedRunIdentity';

import type { preflightCadence } from './roleWakePreflight';

export interface WakeRecoveryData {
  startedAt: number;
  executionId?: string;
  checkpoint?: Awaited<ReturnType<typeof preflightCadence>>['checkpoint'];
  unreadable?: boolean;
  externalSources?: readonly string[];
  firstWeekCheckin?: boolean;
}

const logger = createLogger('RoleProactivity');

/** 「建议」待过目行的摘要：理由优先作一行摘要，全文为醒来产出摘要（与 cron 行同一 digest 形状）。 */
function suggestDigest(result: RoleWakeResult): { digest?: { artifactCount: number; summaryLine?: string; summaryText?: string } } {
  const text = result.summary?.trim();
  const line = result.rationale?.trim() || text?.split(/\r?\n/).find((l) => l.trim())?.trim();
  if (!text && !line) return {};
  return { digest: { artifactCount: 0, ...(line ? { summaryLine: line } : {}), ...(text ? { summaryText: text } : {}) } };
}

/** A wake goes on after its conversation: it logs what it decided and proposed. That is still the role's text. */
export function withRoleWakeAutomation(...args: Parameters<typeof runRoleWakeAutomation>): Promise<RoleWakeResult> {
  return withRoleText({ byRole: args[0].roleId }, () => runRoleWakeAutomation(...args));
}

/** Every wake, including one without a source conversation, owns a visible run record. */
async function runRoleWakeAutomation(input: {
  sessionId: string; roleId: string; trigger: RoleWakeTrigger; title: string;
  recovery?: WakeRecoveryData; resuming?: boolean;
  sourceSessionId?: string; handoffPrompt?: string;
}, run: () => Promise<RoleWakeResult>): Promise<RoleWakeResult> {
  const service = getSessionAutomationService();
  const automationId = roleWakeAutomationId(input.sessionId);
  const copy = sessionAutomationNoticeCopy[getHostUiLocale()];
  const handoff = input.handoffPrompt ? {
    handoffPrompt: input.handoffPrompt,
    nextStage: { prompt: input.handoffPrompt, title: roleWakeNextStageTitle(getHostUiLocale()) },
  } : {};
  try {
    if (!input.resuming) await service.recordCreated({
      id: automationId, sourceSessionId: input.sourceSessionId ?? null,
      type: 'role_wake', status: 'running', title: input.title,
      cadenceLabel: input.trigger === 'event' ? copy.cadenceWakeAfterTask : copy.cadenceWakeScheduled,
      sourceRefId: input.sessionId, resultSessionId: input.sessionId,
      config: { roleId: input.roleId, trigger: input.trigger, ownerProcess: captureLoopOwnerStamp(), wakeRecovery: input.recovery, ...handoff },
    });
  } catch (error) {
    logger.warn('Role wake automation creation feedback failed', { sessionId: input.sessionId, error: String(error) });
  }
  let fromRoleMaterials = false;
  const follow = { roleId: input.roleId, startedAt: input.recovery?.startedAt ?? Date.now(), resuming: !!input.resuming };
  const recordEvent = async (event: RecordAutomationEventInput) => {
    try {
      // The report lands in the source conversation, whose own calls show no material read.
      await service.recordEvent(fromRoleMaterials
        ? { ...event, configPatch: { ...event.configPatch, fromRoleMaterials } } : event);
    } catch (error) {
      logger.warn('Role wake automation result feedback failed', { sessionId: input.sessionId, error: String(error) });
    }
  };
  try {
    const runTracked = () => withMaterialReadTracking(input.sessionId, !!input.resuming, async () => {
      try {
        return await withListedSuggestions(follow, run);
      } finally {
        fromRoleMaterials = usedMaterialsDuringWake();
      }
    });
    const result = input.recovery?.firstWeekCheckin
      ? await roleWakeWriteBackContext.run({ roleId: input.roleId, sessionId: input.sessionId, kind: 'firstWeekProposal' }, runTracked)
      : await runTracked();
    if (result.status === 'interrupted' || result.status === 'cancelled') {
      const interrupted = result.status === 'interrupted';
      const finishedAt = Date.now();
      await recordEvent({
        automationId,
        event: interrupted ? 'failed' : 'cancelled',
        status: interrupted ? 'failed' : 'cancelled',
        recordStatus: interrupted ? 'failed' : 'cancelled',
        resultSessionId: input.sessionId,
        eventId: `${automationId}:${result.status}`,
        lastRunAt: finishedAt,
        skipSourceSessionMessage: true,
        configPatch: {
          ownerProcess: undefined, wakeRecovery: undefined,
          ...(interrupted ? { interruptedByRestart: true } : {}),
          ...handoff,
        },
      });
      return result;
    }
    const silent = result.decision === 'silence';
    const goalFailed = result.advanceGoalStatus === 'aborted';
    // 「建议」要等用户拍板：落 pending_review 并带 config.pendingReview，进待审收件箱；advance/report 不进。
    const awaitingUser = result.decision === 'suggest' && !goalFailed;
    const finishedAt = Date.now();
    await recordEvent({
      automationId,
      event: silent ? 'skipped' : result.advanceGoalStatus === 'met' ? 'stage_ready' : 'completed',
      status: silent ? 'skipped' : goalFailed ? 'failed' : 'completed',
      recordStatus: silent ? 'skipped' : goalFailed ? 'failed' : awaitingUser ? 'pending_review' : 'completed',
      resultSessionId: input.sessionId,
      summary: silent ? copy.roleWakeSilent : `[${result.decision}] ${result.summary || copy.roleWakeFallbackSummary}`,
      eventId: `${automationId}:${result.decision}:${result.advanceGoalStatus ?? 'none'}`,
      lastRunAt: finishedAt,
      configPatch: {
        ownerProcess: undefined, wakeRecovery: undefined,
        ...(awaitingUser ? { pendingReview: { resultSessionId: input.sessionId, at: finishedAt, ...suggestDigest(result) } } : {}),
        decision: result.decision, advanceGoalStatus: result.advanceGoalStatus,
        ...(result.rationale ? { rationale: result.rationale } : {}),
        ...(result.evidence ? { evidence: result.evidence } : {}),
        ...(result.rationaleMissing !== undefined ? { rationaleMissing: result.rationaleMissing } : {}),
        ...handoff,
      },
    });
    return result;
  } catch (error) {
    await recordEvent({
      automationId, event: 'failed', status: 'failed', recordStatus: 'failed',
      resultSessionId: input.sessionId,
      configPatch: { ownerProcess: undefined, wakeRecovery: undefined },
      error: error instanceof UnattendedBudgetUsedUpError ? error.message : String(error), lastRunAt: Date.now(),
    });
    throw error;
  }
}
