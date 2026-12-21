import { isDeepStrictEqual } from 'node:util';
import type { AgentEvent, PermissionRequest, PermissionResponse } from '../../shared/contract';
import { PermissionRequestReason, type PermissionDenialSource } from '../../shared/contract/permission';
import { getDenialRegistry, type GoalApprovalScope } from '../security/denialRegistry';
import { notificationService } from '../services/infra/notificationService';
import { noteCompanionApprovalSettlement } from '../services/companion/companionDecisionSink';
import { createLogger } from '../services/infra/logger';
import { envBlockedToolBatchApprovalArgs, trackEnvBlockedApprovalCancellation } from './runtime/envBlockedToolBatch';
import { recordEnvBlockedSiblingCarryover } from './runtime/envBlockedApprovalCarryover';
import { commandGrantKey } from '../permissions/commandGrantTarget';
import { connectorToolGrantIdentity, isNativeReadOnlyConnectorTool } from '../permissions/connectorToolAccess';
import { noteRunScopedApproval, resolveRunGrantScopeForRequest } from '../permissions/runGrantScope';
import { matchToolGrant, matchFolderGrant } from '../permissions/toolGrantStore';

const logger = createLogger('ApprovalSiblingSettlement');
const FOLLOW_ON_FEEDBACK = 'goal-sticky-host-sibling';

export type PendingApproval = {
  resolve: (
    response: PermissionResponse,
    machineDenial?: PermissionDenialSource,
    updatedArgs?: Record<string, unknown>,
    message?: string,
    attendedFeedback?: 'superseded' | typeof FOLLOW_ON_FEEDBACK,
    skipAttendedMirrorSettlement?: boolean,
  ) => void;
  request: PermissionRequest;
  /** B2: 无人值守停车挂起的审批（有 pending_approvals 行）。resolve 走 repo-changes 裁决口。 */
  parked?: boolean;
  expiringToDraft?: boolean;
};

type ToolBatch = NonNullable<PermissionRequest['origin']>['toolBatch'];
type Settlement =
  | { kind: 'answer'; answered: PermissionRequest; response: PermissionResponse; parked: boolean }
  | { kind: 'grant'; answered: PermissionRequest; runOnly: boolean }
  | { kind: 'withdraw'; request: PermissionRequest };

export class ApprovalSiblingSettlement {
  // Host-only provenance follows the same request across interactive -> detached parking.
  private readonly contexts = new WeakMap<PermissionRequest, {
    toolBatch: ToolBatch;
    scope?: Readonly<GoalApprovalScope>;
  }>();

  constructor(
    private readonly pendingPermissions: Map<string, PendingApproval>,
    private readonly onEvent: (event: AgentEvent) => void,
    private readonly rejectParked: (id: string, feedback: string, source: 'cancelled' | 'goal-sticky-host', message?: string) => boolean,
    private readonly withdrawInteractive: (id: string) => boolean,
  ) {}

  capture(request: PermissionRequest, toolBatch: ToolBatch): void {
    const scope = getDenialRegistry().currentGoalScope();
    const ownerRun = toolBatch?.runId ?? scope?.runId;
    if (request.backgroundLane || request.backgroundTask || request.agentId || request.outsideAgentTurn
      || (request.runId && ownerRun && request.runId !== ownerRun)
      || (scope?.runId && toolBatch && scope.runId !== toolBatch.runId)) return;
    this.contexts.set(request, { toolBatch, scope });
  }

  trackWithdrawal(request: PermissionRequest): void {
    const toolBatch = this.contexts.get(request)?.toolBatch;
    const entry = this.pendingPermissions.get(request.id);
    if (!toolBatch || !entry) return;
    // A detach replaces the interactive waiter with a separately owned inbox waiter.
    const cancel = () => this.pendingPermissions.get(request.id) === entry
      && this.settle({ kind: 'withdraw', request }).length > 0;
    const status = trackEnvBlockedApprovalCancellation({ toolBatch, requestId: request.id, parked: entry.parked, cancel });
    if (status === 'already-withdrawn') cancel();
  }

  settle(input: Settlement): string[] {
    if (input.kind === 'withdraw') {
      const { request } = input;
      const { id } = request;
      const pending = this.pendingPermissions.get(id);
      if (pending?.request !== request) return [];
      if (pending.parked) {
        if (!this.rejectParked(id, 'env-blocked-sibling', 'cancelled')) return [];
        this.dismiss(request);
      } else {
        if (!this.withdrawInteractive(id)) return [];
        this.retract(id);
        recordEnvBlockedSiblingCarryover({ toolBatch: this.contexts.get(request)?.toolBatch, request });
      }
      return [id];
    }
    if (input.kind === 'grant') return this.settleGrant(input.answered, input.runOnly);
    const { answered, response, parked } = input;
    if (response === 'deny') return this.settleDenied(answered);
    if (!parked && (response === 'allow_run' || response === 'allow_24h' || response === 'allow_session' || response === 'allow_standing')) {
      return this.settleGrant(answered, response === 'allow_run');
    }
    return [];
  }

  private goal(request: PermissionRequest) {
    const context = this.contexts.get(request);
    if (!context || !request.sessionId || request.handback || request.details.sensitiveStep
      || request.type === 'directory_access' || context.scope?.enabled === false) return;
    const { scope, toolBatch } = context;
    if (!toolBatch?.batchId || !toolBatch.runId || !toolBatch.toolCallId) return;
    const { runId, batchId } = toolBatch;
    return { ...request, sessionId: request.sessionId, runId, sourceMessageId: scope?.sourceMessageId ?? request.sourceMessageId,
      batchId, analysisFailed: scope?.analysisFailed, args: envBlockedToolBatchApprovalArgs(toolBatch) };
  }

  private settleDenied(answered: PermissionRequest): string[] {
    const source = this.goal(answered);
    if (!source || source.analysisFailed) return [];
    const settled: string[] = [];
    for (const [id, sibling] of [...this.pendingPermissions]) {
      const candidate = this.goal(sibling.request);
      if (candidate?.sessionId !== source.sessionId || candidate.runId !== source.runId
        || candidate.batchId !== source.batchId || this.pendingPermissions.get(id) !== sibling) continue;
      // A sticky file effect can block a future ask across tools. It is not evidence
      // that two existing cards describe the same action. Only schema-declared
      // native reads share a class across arguments.
      if (candidate.tool !== source.tool || candidate.type !== source.type
        || candidate.boundary?.id !== source.boundary?.id) continue;
      const sameRead = isNativeReadOnlyConnectorTool(source.tool, source.details.action)
        && isNativeReadOnlyConnectorTool(candidate.tool, candidate.details.action);
      if (!sameRead && (!isDeepStrictEqual(source.details, candidate.details)
        || !isDeepStrictEqual(source.args, candidate.args))) continue;
      const verdict = getDenialRegistry().refuseIfGoalDenied(candidate, {
        afterDenial: source, analysisFailed: candidate.analysisFailed, log: false,
      });
      if (!verdict) continue;
      if (sibling.parked) {
        if (!this.rejectParked(id, FOLLOW_ON_FEEDBACK, verdict.denialSource, verdict.message)) continue;
      } else {
        this.pendingPermissions.delete(id);
        noteCompanionApprovalSettlement({ requestId: id, outcome: 'cancelled' });
        sibling.resolve('deny', verdict.denialSource, undefined, verdict.message, FOLLOW_ON_FEEDBACK);
        this.retract(id);
      }
      this.dismiss(sibling.request);
      settled.push(id);
    }
    return settled;
  }

  private dismiss(request: PermissionRequest): void {
    try {
      this.onEvent({ type: 'permission_request', data: { ...request, resolved: true } });
    } catch (error) {
      logger.warn('Sibling approval dismissal failed', error);
    }
  }

  private retract(id: string): void {
    try {
      notificationService.retractNeedsInput(id);
    } catch (error) {
      logger.warn('Sibling approval notification retract failed', error);
    }
  }

  /**
   * 模型一次并发发出几个同类调用时，卡是同时弹的：用户在第一张上点「本次任务内允许」，
   * 其余几张已在授权之前问出，preAsk 碰不到它们（11-17 真机：连弹三张查看日程）。
   * 只放行 host 标过 grantEligible（询问时无任何强制确认）且现在确能命中授权的同会话请求，
   * 按一次性 allow 结、不再铸权，并告诉界面这张已在别处裁决。
   */
  private settleGrant(answered: PermissionRequest, runOnly: boolean): string[] {
    const sessionId = answered.sessionId;
    if (!sessionId) return [];
    const answeredScope = resolveRunGrantScopeForRequest(answered);
    if (runOnly && !answeredScope) return [];
    const settledIds: string[] = [];
    for (const [id, sibling] of [...this.pendingPermissions]) {
      const req = sibling.request;
      // ShellHighRisk labels every Bash request. Only a grant-eligible command can reuse this run grant.
      const blockedReason = req?.reasonCode
        && !(runOnly && req.reasonCode === PermissionRequestReason.ShellHighRisk && req.type === 'command');
      if (sibling.parked || req?.sessionId !== sessionId) continue;
      // folderGrant 由执行器给出，本身就说明没有别的强制确认。
      const folder = runOnly ? undefined : req.details?.folderGrant;
      const folderHit = folder !== undefined && matchFolderGrant(req.tool, folder);
      if (!folderHit && (req.details?.grantEligible !== true || req.forceConfirm || blockedReason)) continue;
      const identity = connectorToolGrantIdentity(req.tool, req.details?.standingGrantTarget ?? null);
      if (!identity) continue;
      const commandTarget = commandGrantKey(req.tool, req.details?.commandGrantTarget, sessionId, req.details);
      const scopeKey = resolveRunGrantScopeForRequest(req);
      if (runOnly && scopeKey !== answeredScope) continue;
      const tier = folderHit ? 'always' : commandTarget
        ? matchToolGrant(sessionId, identity.tool, identity.target, undefined, commandTarget, scopeKey)
        : matchToolGrant(sessionId, identity.tool, identity.target, undefined, undefined, scopeKey);
      if (!tier || (runOnly && tier !== 'run')) continue;
      // 与 preAsk 同判据：本会话刚被拒过的同目标动作不因授权顺带放行。
      if (getDenialRegistry().refuseIfGoalDenied(req, { log: false })) continue;
      logger.info('Pending approval settled by a grant answered on a sibling card', { requestId: id, tool: req.tool, via: answered.id });
      this.pendingPermissions.delete(id);
      settledIds.push(id);
      this.retract(id);
      this.dismiss(req);
      if (tier === 'run') noteRunScopedApproval(req);
      sibling.resolve('allow');
    }
    return settledIds;
  }
}
