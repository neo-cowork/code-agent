import type { Database } from 'better-sqlite3';
import { INTERACTION_TIMEOUTS } from '../../shared/constants';
import type { PermissionResponse } from '../../shared/contract';
import { isApprovePermissionResponse } from '../../shared/contract/permission';
import { NL_RULE_K2_TEXT } from '../../shared/nlRuleRestate';
import { roleWakeAutomationId } from '../../shared/unattendedRunIdentity';
import { getConfiguredApplicationRunRegistry } from '../app/applicationRunRegistry';
import { captureLoopOwnerStamp } from '../loop/loopOwnership';
import { dispatchLedgerToolApproval, persistedToolCall, rejectLedgerToolApproval } from '../runtime/ledgerToolExecution';
import { SessionRepository } from '../services/core/repositories/SessionRepository';
import { createLogger } from '../services/infra/logger';
import { finishWakeExecution, markInterruptedRoleWakes } from '../services/roleAssets/roleWakeStartupRecovery';
import { closeOwnedWakeDurableRun } from '../services/roleAssets/roleWakeCancellation';
import { permissionDenialError } from '../tools/toolPermissionClassification';
import { restoreParkedFileRead } from './parkedApprovalFileRead';
import type { ParkedApprovalResumeOutcome, ParkedApprovalResumePorts } from './parkedApprovalResume';
import { classifyParkedToolApprovalForSurvival, parseParkedApprovalPayload } from './parkedApprovalSurvival';
import { wakeAllowsTool, type WakeRejoin } from './wakeRejoin';

const logger = createLogger('WakeApproval');

function owns(db: Database, runId: string): boolean {
  const registry = getConfiguredApplicationRunRegistry();
  const envelope = registry?.getDurableEnvelope(runId);
  const owner = envelope?.owner;
  return !!owner && !!registry?.hasDurableOwner(runId) && envelope.status === 'waiting'
    && !!db.prepare(`SELECT 1 FROM durable_runs WHERE run_id=? AND process_instance_id=? AND owner_epoch=?
      AND lease_expires_at>? AND status='waiting'`).get(runId, owner.processInstanceId, owner.epoch, Date.now());
}

async function waitForOwner(db: Database, runId: string): Promise<boolean> {
  const deadline = performance.now() + INTERACTION_TIMEOUTS.WAKE_OWNER_WAIT;
  logger.info('Waiting for wake ownership', { runId, owned: owns(db, runId) });
  while (!owns(db, runId)) {
    if (performance.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, INTERACTION_TIMEOUTS.WAKE_OWNER_POLL));
  }
  return true;
}

async function continueWake(db: Database, wake: WakeRejoin, denied: boolean) {
  const { resumeWakeSession } = await import('../services/roleAssets/roleProactivity');
  const result = await resumeWakeSession({ ...wake, denied });
  if (result.status === 'interrupted' || result.status === 'cancelled') {
    finishWakeExecution(db, wake.recovery.executionId, result.status, Date.now(), undefined, undefined, result.sessionId);
    return;
  }
  finishWakeExecution(db, wake.recovery.executionId,
    result.advanceGoalStatus === 'aborted' || result.advanceGoalPauseReason ? 'failed' : 'completed', Date.now(), result);
}

function interruptClaim(db: Database, wake: WakeRejoin, error: unknown) {
  logger.warn('Claimed wake interrupted', { runId: wake.runId, error: String(error) });
  const now = Date.now();
  db.prepare(`UPDATE session_automations SET status='failed',updated_at=?,
    config_json=json_set(json_remove(config_json,'$.ownerProcess','$.wakeRecovery'),'$.interruptedByRestart',json('true'))
    WHERE id=? AND status='running' AND json_extract(config_json,'$.wakeClaim.runId')=?`)
    .run(now, roleWakeAutomationId(wake.sessionId), wake.runId);
  finishWakeExecution(db, wake.recovery.executionId, 'failed', now);
  const registry = getConfiguredApplicationRunRegistry();
  // A failure before the continuation starts leaves the run waiting; close it too.
  const status = registry?.hasDurableOwner(wake.runId) ? registry.getDurableEnvelope(wake.runId)?.status : undefined;
  if (registry && (status === 'running' || status === 'waiting')) {
    void registry.terminalDurable(wake.runId, {
      now, status: 'cancelled', reason: 'wake_continuation_failed',
      event: { type: 'run_cancelled', payload: { sessionId: wake.sessionId }, recordedAt: now },
    }).catch((cause: unknown) => logger.warn('Wake terminal failed', { runId: wake.runId, cause: String(cause) }));
  }
}

export async function decideWakeApproval(
  ports: ParkedApprovalResumePorts, requestId: string, response: PermissionResponse, sessionId: string,
): Promise<ParkedApprovalResumeOutcome> {
  const { repo } = ports;
  const db = repo.ledger;
  const sessions = new SessionRepository(db);
  const doneByUser = response === 'user_did_it';
  const approved = isApprovePermissionResponse(response);
  function inspect() {
    const row = repo.getById(requestId);
    if (row?.status !== 'pending' || row.kind !== 'tool_approval') return null;
    const payload = parseParkedApprovalPayload(row.payloadJson);
    const messages = sessions.getMessages(sessionId);
    const verdict = classifyParkedToolApprovalForSurvival({ db, payload, messages, now: Date.now(),
      workingDirectory: sessions.getSession(sessionId)?.workingDirectory || null, sessionOriginKind: 'cron' });
    if (!verdict.survive || verdict.wake?.sessionId !== sessionId) {
      const reason = verdict.survive ? 'run_ended_after_restart' as const : verdict.reason;
      repo.resolve({ id: requestId, status: 'rejected', feedback: 'Auto-rejected after restart: ' + reason, resolvedAt: Date.now() });
      markInterruptedRoleWakes(db);
      return { reason, rejectedRunId: payload?.sessionId === sessionId ? payload.nativeRunId : undefined };
    }
    return { wake: verdict.wake, toolCallId: verdict.toolCallId, messages };
  }
  const lost = { handled: true, status: 'lost_race' } as const;
  const retry = { handled: true, status: 'retry' } as const;
  const first = db.transaction(inspect).immediate();
  if (!first) return lost;
  if (!first.wake) {
    if (first.rejectedRunId) void closeOwnedWakeDurableRun(first.rejectedRunId, sessionId);
    return { handled: true, status: 'closed', reason: first.reason };
  }
  const { runId, roleId } = first.wake;
  if (!await waitForOwner(db, runId)) return retry;
  const { reloadAgentRegistry, resolveAgent } = await import('./agentRegistry');
  await reloadAgentRegistry();
  const { isPersistentRole } = await import('../services/roleAssets/roleAssetService');
  const { assertUnattendedBudgetAvailable, UnattendedBudgetUsedUpError } = await import('../services/roleAssets/unattendedBudgetGate');
  const { createApplicationNativeRecoveryPorts } = await import('../app/nativeRecoveryHost');
  const state = getConfiguredApplicationRunRegistry()?.getDurableCheckpointState(runId);
  const { isNativeRecoveryDescriptor } = await import('../runtime/nativeRecoveryHost');
  const scope = isNativeRecoveryDescriptor(state) && state.workspace.scope;
  const current = isNativeRecoveryDescriptor(state) && (!scope || await createApplicationNativeRecoveryPorts().resolveWorkspaceScopeVersion?.(scope) === scope.version);
  const valid = current && await isPersistentRole(roleId);
  let budgetUsedUp: string | undefined;
  try {
    if (approved) assertUnattendedBudgetAvailable();
  } catch (error) {
    if (!(error instanceof UnattendedBudgetUsedUpError)) throw error;
    budgetUsedUp = error.message;
  }
  const claim = db.transaction(() => {
    const checked = inspect();
    if (!checked?.wake) return checked;
    const expert = resolveAgent(roleId);
    const call = persistedToolCall(checked.messages, checked.toolCallId);
    if (!valid || !expert || !call || !wakeAllowsTool(roleId, call.toolCall.name, expert.tools)
      || checked.wake.runId !== runId || checked.wake.roleId !== roleId) {
      repo.resolve({ id: requestId, status: 'rejected', feedback: 'Auto-rejected after restart: args_unavailable', resolvedAt: Date.now() });
      markInterruptedRoleWakes(db);
      return { reason: 'args_unavailable' as const };
    }
    if (!owns(db, runId)) return retry;
    const now = Date.now();
    if (budgetUsedUp) {
      // Nothing runs: close the card and record why, like a wake started with no budget left.
      if (!repo.resolve({ id: requestId, status: 'rejected', feedback: 'Auto-rejected after restart: unattended_budget_used_up', resolvedAt: now })) return null;
      finishWakeExecution(db, checked.wake.recovery.executionId, 'failed', now, undefined, budgetUsedUp);
      markInterruptedRoleWakes(db);
      return { reason: 'unattended_budget_used_up' as const, wake: undefined };
    }
    if (!repo.resolve({ id: requestId, status: approved ? 'approved' : 'rejected',
      feedback: approved ? 'approved after restart' : doneByUser ? 'user did it themselves after restart' : 'rejected by user after restart', resolvedAt: now })) return null;
    // This marker fences even native checkpoints with no approval operation.
    const marker = db.prepare(`UPDATE session_automations SET config_json=json_set(config_json,
      '$.wakeClaim',json(?),'$.ownerProcess',json(?)),updated_at=?
      WHERE id=? AND status='running' AND json_extract(config_json,'$.wakeClaim') IS NULL`)
      .run(JSON.stringify({ requestId, runId }), JSON.stringify(captureLoopOwnerStamp()), now, roleWakeAutomationId(sessionId));
    if (!marker.changes) throw new Error('WAKE_CLAIM_LOST');
    return checked;
  }).immediate();
  if (!claim) return lost;
  if ('status' in claim) return claim;
  if (!claim.wake) {
    void closeOwnedWakeDurableRun(runId, sessionId);
    return { handled: true, status: 'closed', reason: claim.reason };
  }
  const { wake, messages, toolCallId } = claim;
  logger.info('Wake approval claimed', { requestId, runId, toolCallId, approved });
  try {
    const registry = getConfiguredApplicationRunRegistry();
    if (!registry) throw new Error('WAKE_OWNER_LOST');
    await registry.resetDurableResumeBudget(runId);
    const call = persistedToolCall(messages, toolCallId);
    if (!call) throw new Error('WAKE_CALL_MISSING');
    // A wake has no delegated-task marker; restore the expert's rule context so role-scoped denies still apply.
    const { withRecoveredRunUserRuleContext } = await import('../permissions/runPolicySnapshot');
    const result = approved ? await withRecoveredRunUserRuleContext(sessionId, runId, { roleId }, async () => dispatchLedgerToolApproval(ports, {
      messages, toolCallId, sessionId, runId, workingDirectory: wake.workspacePath,
      preflightFailure: await restoreParkedFileRead(messages, call.assistantMessage, call.toolCall, sessionId, wake.workspacePath),
    })) : await rejectLedgerToolApproval(ports, {
      messages, toolCallId, sessionId, doneByUser,
      reason: doneByUser ? NL_RULE_K2_TEXT.handbackDoneModelText(call.toolCall.name)
        : permissionDenialError(call.toolCall.name, 'user').modelText,
    });
    if (result.status === 'payload_unavailable' || result.status === 'already_present') throw new Error('WAKE_RESULT_UNCERTAIN');
    void continueWake(db, wake, (!approved && !doneByUser) || result.status === 'not_executed').catch(error => interruptClaim(db, wake, error));
    return { handled: true, ...result };
  } catch (error) {
    interruptClaim(db, wake, error);
    return { handled: true, status: 'closed', reason: 'run_ended_after_restart' };
  }
}
