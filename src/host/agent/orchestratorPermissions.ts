// ============================================================================
// Orchestrator Permissions - Permission and approval state
// ============================================================================

import { getSpawnGuard } from './spawnGuard';
import { beginWorkflowChildApproval } from './workflowToolApprovals';
import type { AgentEvent, AppSettings, PermissionRequest, PermissionResponse } from '../../shared/contract';
import type { PermissionAskResult, PermissionDeliveryOutcome, PermissionDenialSource } from '../../shared/contract/permission';
import { isApprovePermissionResponse, PermissionRequestReason } from '../../shared/contract/permission';
import type { PendingApprovalKind } from '../../shared/contract/pendingApproval';
import { INTERACTION_TIMEOUTS } from '../../shared/constants/timeouts';
import { OUTBOUND_APPROVAL_DEGRADE } from '../../shared/constants/pendingApproval';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../shared/parkedApprovalClosure';
import { getDenialRegistry } from '../security/denialRegistry';
import { generatePermissionRequestId } from '../../shared/utils/id';
import type { ExecutionTopology } from '../permissions';
import { getPermissionModeManager } from '../permissions/modes';
import { isUnattendedAllowedReadOnlyTool } from '../permissions/unattendedReadOnlyTools';
import { approveByScheduleWriteGrant, writeGrantFolderForParking } from '../cron/cronWriteGrant';
import { getSessionAutomationService } from '../services/sessionAutomation/sessionAutomationService';
import { notificationService } from '../services/infra/notificationService';
import type { InsertPendingApprovalInput, PendingApprovalRepository } from '../services/core/repositories/PendingApprovalRepository';
import { terminalApprovalPreviewText } from '../tools/modules/terminal/terminalApprovalPreview';
import { EDITABLE_PERMISSION_TIMEOUT_MS, isEditableTool } from '../../shared/contract/permissionEdit';
import { buildApprovalLedgerRow, buildBashApprovalDescription, buildParkedArgsPreview, hasBackgroundRunIdentity } from './approvalLedgerRow';
import { clearAttendedApprovalLive, markAttendedApprovalLive } from './attendedLiveApprovals';
import { approvalParkEvents } from './approvalParkEvents';
import {
  buildUnattendedDegradeFeedback,
  noteUnattendedApprovalDenial,
  noteUnattendedApprovalTimeout,
  UNATTENDED_APPROVAL_TIMEOUT,
} from './unattendedApprovalTerminal';
import { NL_RULE_K2_TEXT } from '../../shared/nlRuleRestate';
import { connectorApprovalDetails } from '../permissions/connectorApprovalDetails';
import { withUserRequestQuote } from '../permissions/approvalUserRequest';
import { noteSteerSuperseded, quoteAnchorAfterSteer, refuseSupersededReRequest } from './steerSupersedeRegistry';
import { commandGrantKey } from '../permissions/commandGrantTarget';
import { connectorToolGrantIdentity } from '../permissions/connectorToolAccess';
import { noteRunScopedApproval, resolveRunGrantScopeForRequest } from '../permissions/runGrantScope';
import { matchToolGrant, matchFolderGrant } from '../permissions/toolGrantStore';
import { getPermissionLevel } from './orchestrator/modelConfigResolver';
import { createLogger } from '../services/infra/logger';
import { approvalAnswerFromPermission, isCompanionApprovalResponding, noteCompanionApprovalSettlement } from '../services/companion/companionDecisionSink';
import { holdStallClock } from './stallObserver';
import { trackEnvBlockedApprovalCancellation } from './runtime/envBlockedToolBatch';
import { recordEnvBlockedSiblingCarryover } from './runtime/envBlockedApprovalCarryover';
import { buildApprovalNotification, resolveParkedNoticeContext } from '../services/infra/approvalNotification';

// 放在其余 import 之后：humanGrantPolicy 的依赖链经环路回到本模块，靠前会让依赖本模块的
// 通知链测试（parkedApprovalBannerClickRoute）装载顺序错乱。
import { canAlwaysAllow, recordHumanGrant } from '../permissions/humanGrantPolicy';
const logger = createLogger('AgentOrchestrator');

/** 交互审批只提醒、不裁决；运行取消/会话切换负责最终清理。 */
const INTERACTIVE_PERMISSION_REMINDER_MS = 30 * 60_000;

/**
 * 重新确认「还有没有面能裁决这条审批」的节拍。
 * ponytail: 用轮询是因为「面还在吗」是随时间衰减的条件，而没有可订阅的事件——companion
 * 通道是被 LanCompanionServer 自己的 prune() 定时拆掉的，不会回头通知这里。节拍只决定
 * 「多久发现面没了」，发现之后 fail-closed 时钟从那一刻起整段重新计时，不会漏掉截止点。
 * 取 15s 还因为它整除 60s 与 5min 两档预算，无面路径的到期时刻与改造前逐毫秒一致。
 * 要更快就调小它，或者让审批面在消失时主动通知（那时这段轮询就该删掉）。
 */
const APPROVAL_UI_RECHECK_MS = 15_000;

type OrchestratorPermissionRequest = Omit<PermissionRequest, 'id' | 'timestamp'>;

/** 停车审批裁决的三态：赢了 / 没赢（抢答、过期、宿主已丢）/ 台账瞬时写不进去（可重试）。 */
type ParkedResolution = 'resolved' | 'lost' | 'storage_unavailable';

function toDeliveryOutcome(resolution: ParkedResolution): PermissionDeliveryOutcome {
  if (resolution === 'resolved') return 'delivered';
  return resolution === 'storage_unavailable' ? 'storage_unavailable' : 'unknown_request';
}

/** 归一化审批响应为「放行/拒绝」。判定单一真源在共享契约（allow_standing 与
 * allow_run/allow_24h 在放行语义上等价 allow）。 */
function isApproveResponse(response: PermissionResponse): boolean {
  return isApprovePermissionResponse(response);
}

/** decisionTrace.steps → `<layer>:<rule>` 规则 id 列表；截 8 条，无 trace 时为空数组
 * （N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1 的「Approval request raised」取证件）。 */
function decisionRuleIdsFromTrace(trace: PermissionRequest['decisionTrace']): string[] {
  return (trace?.steps ?? []).slice(0, 8).map((step) => `${step.layer}:${step.rule}`);
}

/**
 * 审批应答 → 富结果。走到这里的 'deny' 有两种来源：真人点了拒绝，或
 * `drainPendingPermissions`（取消/新消息）统一解除。后者是机器做的判断，
 * 账本必须能分出来（N-PERMTRACE）。
 */
function toAskResult(
  response: PermissionResponse,
  machineDenial?: PermissionDenialSource,
  updatedArgs?: Record<string, unknown>,
  message?: string,
): PermissionAskResult {
  // N-PERM-NL-RULES-K2：handback「我做完了」——不执行，把「用户亲自做、勿重试、继续
  // 别的活」的说明带给模型；userDidIt 让消费端以成功形落结果，不记失败。
  if (response === 'user_did_it') {
    return { approved: false, denialSource: machineDenial ?? 'user', userDidIt: true, ...(message ? { message } : {}) };
  }
  if (isApproveResponse(response)) {
    if (!updatedArgs) return { approved: true, approvalSource: 'user' };
    // N-WRITEBACK-EDIT：改过的参数只配一次性放行。配会话/长期授权 = 把改过的内容当成
    // 同类操作的记忆，语义不成立，fail-closed 拒。
    if (response !== 'allow') {
      return { approved: false, denialSource: 'fail-closed', message: 'edited arguments require a one-time allow' };
    }
    return { approved: true, approvalSource: 'user', updatedArgs };
  }
  return {
    approved: false,
    denialSource: machineDenial ?? 'user',
    ...(message ? { message } : {}),
  };
}

export class OrchestratorPermissionIsland {
  private pendingPermissions: Map<string, {
    resolve: (
      response: PermissionResponse,
      machineDenial?: PermissionDenialSource,
      updatedArgs?: Record<string, unknown>,
      message?: string,
      attendedFeedback?: 'superseded',
      skipAttendedMirrorSettlement?: boolean,
    ) => void;
    request: PermissionRequest;
    /** B2: 无人值守停车挂起的审批（有 pending_approvals 行）。resolve 走 repo-changes 裁决口。 */
    parked?: boolean;
    expiringToDraft?: boolean;
  }> = new Map();
  private readonly injectedPendingApprovalRepo?: PendingApprovalRepository;
  private cachedPendingApprovalRepo: PendingApprovalRepository | null = null;

  constructor({
    getSettings,
    isDevModeAutoApproveEnabled,
    getExecutionTopology,
    hasApprovalUi,
    isDetachedRun = () => false,
    backgroundTaskLane = false,
    backgroundTask,
    onEvent,
    injectedPendingApprovalRepo,
  }: {
    getSettings: () => AppSettings;
    isDevModeAutoApproveEnabled: () => boolean;
    getExecutionTopology: () => ExecutionTopology;
    hasApprovalUi: (request: PermissionRequest) => boolean;
    isDetachedRun?: () => boolean;
    backgroundTaskLane?: boolean;
    backgroundTask?: PermissionRequest['backgroundTask'];
    onEvent: (event: AgentEvent) => void;
    injectedPendingApprovalRepo?: PendingApprovalRepository;
  }) {
    this.getSettings = getSettings;
    this.isDevModeAutoApproveEnabled = isDevModeAutoApproveEnabled;
    this.getExecutionTopology = getExecutionTopology;
    this.hasApprovalUi = hasApprovalUi;
    this.isDetachedRun = isDetachedRun;
    this.backgroundTaskLane = backgroundTaskLane;
    this.backgroundTask = backgroundTask;
    this.onEvent = onEvent;
    this.injectedPendingApprovalRepo = injectedPendingApprovalRepo;
  }

  private readonly getSettings: () => AppSettings;
  private readonly isDevModeAutoApproveEnabled: () => boolean;
  private readonly getExecutionTopology: () => ExecutionTopology;
  private readonly isDetachedRun: () => boolean;
  private readonly backgroundTaskLane: boolean;
  private readonly backgroundTask: PermissionRequest['backgroundTask'];
  private readonly hasApprovalUi: (request: PermissionRequest) => boolean;
  private readonly onEvent: (event: AgentEvent) => void;

  handlePermissionResponse(requestId: string, response: PermissionResponse, updatedArgs?: Record<string, unknown>): PermissionDeliveryOutcome {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) {
      // 这条分支就是「用户点了『允许』，然后什么也没发生」的现场（2026-07-26 真机踩到）：
      // 60s 交互门超时后条目已被删除，迟到的点击落进虚空——**两端都不可见**，
      // 用户只看到「失败」，日志里一个字都没有，无从查起。
      // 任何丢弃分支必须留痕，且要指名道姓说清是谁被丢了。
      logger.warn('Permission response for unknown/expired request, dropped', {
        requestId,
        response,
        knownRequestIds: [...this.pendingPermissions.keys()],
      });
      return 'unknown_request';
    }
    // B2: 停车挂起的审批走 repo-changes 裁决口（会话卡 / 收件箱两口共用）。
    if (pending.parked) {
      if (updatedArgs) {
        // 停车审批（飞书卡/收件箱）没有编辑口；带着改过的参数来的应答不可信，fail-closed 拒。
        logger.warn('Edited arguments on a parked approval, denying', { requestId, tool: pending.request?.tool });
        return toDeliveryOutcome(
          this.tryResolveParkedApproval(requestId, 'deny', 'edited arguments not accepted on parked approval', 'fail-closed'),
        );
      }
      logger.info('Permission response delivered to parked approval', { requestId, response, tool: pending.request?.tool });
      return toDeliveryOutcome(this.tryResolveParkedApproval(requestId, response));
    }
    // 成功路径也要留痕：没有这条就无法区分「点击没到 host」和「到了但没生效」，
    // 2026-07-26 那次排查整整卡在这个区分上。
    logger.info('Permission response delivered', { requestId, response, tool: pending.request?.tool, edited: Boolean(updatedArgs) });
    this.pendingPermissions.delete(requestId);
    noteCompanionApprovalSettlement({
      requestId,
      outcome: 'answered',
      answer: approvalAnswerFromPermission(response),
    });
    // 手机先答：桌面卡片还挂着，必须让它知道这条已在别处裁决，否则它会一直留到
    // 迟到的点击撞上 unknown_request（N-COMPANION-APPROVAL-DESKTOP-RESOLVED）。
    // 只在 companion respond 的 deliver 窗口内发——桌面先点的那条路一个字节都不变。
    // 与 settleTimedOut 同形（加法字段），在 Promise 释放之前发出。
    if (isCompanionApprovalResponding(requestId)) {
      this.onEvent({
        type: 'permission_request',
        data: {
          ...pending.request,
          resolved: true,
          decision: isApproveResponse(response) ? 'once' : 'deny',
          resolvedBy: 'companion',
        },
      });
    }
    // 前台卡被人答了也要撤回已投递的「需要授权」补提醒：否则 renderer 离开期间的提醒队列
    // 留着已处理的条目，用户回来看到「有 N 条提醒」点进去什么都没有（11-17 真机）。
    try {
      notificationService.retractNeedsInput(requestId);
    } catch (err) {
      logger.warn('Answered approval notification retract failed', err);
    }
    pending.resolve(response, undefined, updatedArgs);
    if (response === 'allow_run' || response === 'allow_24h' || response === 'allow_session' || response === 'allow_standing') {
      this.settleSiblingsCoveredByGrant(pending.request, response === 'allow_run');
    }
    return 'delivered';
  }

  /**
   * 模型一次并发发出几个同类调用时，卡是同时弹的：用户在第一张上点「本次任务内允许」，
   * 其余几张已在授权之前问出，preAsk 碰不到它们（11-17 真机：连弹三张查看日程）。
   * 只放行 host 标过 grantEligible（询问时无任何强制确认）且现在确能命中授权的同会话请求，
   * 按一次性 allow 结、不再铸权，并告诉界面这张已在别处裁决。
   */
  settleSiblingsCoveredByGrant(answered: PermissionRequest, runOnly: boolean): string[] {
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
      try {
        notificationService.retractNeedsInput(id);
      } catch (err) {
        logger.warn('Sibling approval notification retract failed', err);
      }
      this.onEvent({ type: 'permission_request', data: { ...req, resolved: true } });
      if (tier === 'run') noteRunScopedApproval(req);
      sibling.resolve('allow');
    }
    return settledIds;
  }

  /**
   * Renderer 重建时的只读快照源。审批的 resolver 与完整请求一直归 host 持有；
   * 返回副本，避免 UI 恢复链拿到内部 Map 里的可变对象。
   */
  listPendingRequests(): PermissionRequest[] {
    return [...this.pendingPermissions.values()].map(({ request }) => ({
      ...request,
      details: request.details ? { ...request.details } : request.details,
    }));
  }

  /**
   * B2 first-responder-wins 裁决口。会话内 permissionResponse 和收件箱 resolve 两个入口
   * 都汇入这里：以 pending_approvals 的 UPDATE changes 数为唯一裁决——changes=0 表示
   * 该行已被抢答/过期/orphaned，第二口静默 no-op，绝不二次 resolve 内存 Promise。
   * 内存 Map delete 只在 repo 裁决赢了之后做。
   */
  resolveParkedApproval(
    id: string,
    response: PermissionResponse,
    feedbackOverride?: string,
    /** 非空表示这次 'deny' 是机器做的（24h 兜底过期等），不是用户点的。 */
    machineDenial?: PermissionDenialSource,
  ): boolean {
    return this.tryResolveParkedApproval(id, response, feedbackOverride, machineDenial) === 'resolved';
  }

  /**
   * 与 `resolveParkedApproval` 同一条裁决口，但把「没赢」拆成两种，因为上层对这两种
   * 的处置完全相反：`'lost'`（抢答/过期/宿主已丢）该把台账行收掉，`'storage_unavailable'`
   * （台账这一次写不进去）必须原样留着等重试。两者混成一个 false 正是
   * 「用户点了允许 → 被记成永久 rejected + 一句假理由」的成因。
   */
  private tryResolveParkedApproval(
    id: string,
    response: PermissionResponse,
    feedbackOverride?: string,
    machineDenial?: PermissionDenialSource,
    draft?: InsertPendingApprovalInput,
  ): ParkedResolution {
    const pending = this.pendingPermissions.get(id);
    if (!pending) return 'lost';
    if (pending.expiringToDraft && isApproveResponse(response)) return 'storage_unavailable';
    const repo = this.getPendingApprovalRepo();
    if (repo) {
      const status = isApproveResponse(response) ? 'approved' : 'rejected';
      let changes: number;
      try {
        const settlement = {
          id,
          status,
          feedback: feedbackOverride ?? (response === 'user_did_it' ? 'user did it themselves' : null),
          resolvedAt: Date.now(),
        } as const;
        changes = draft ? repo.replaceTimedOutApprovalWithDraft(settlement, draft) : repo.resolve(settlement);
      } catch (err) {
        logger.warn(`Parked approval repo.resolve failed for ${id}, keeping it decidable`, err);
        // 瞬时写失败不动内存 Promise，也不许上层据此改台账终态——用户再点一次要能成。
        return 'storage_unavailable';
      }
      if (changes === 0) {
        logger.info(`Parked approval ${id} already resolved/expired, ignoring second responder`);
        return 'lost';
      }
      approvalParkEvents.emit('resolved', { id, sessionId: pending.request.sessionId ?? null, status });
      // 裁决赢了就把停车时发的那条「有操作等你确认」撤回（N-FIX-PARKED-BANNER-STALE-AFTER-RESOLVE）：
      // 错过横幅的用户回来不该再被一条已处理完的停车提醒误导。approve/deny/timeout 的赢面
      // 出口都汇到这一行；没赢（抢答/过期/台账写不进）不撤——赢的那次已经撤过。停车时若
      // 通知被策略拦下没投递，retractNeedsInput 自身是 no-op。
      try {
        notificationService.retractNeedsInput(id);
      } catch (err) {
        logger.warn('Parked approval notification retract failed', err);
      }
    }
    // B4 铸权：仅当人工在停车审批卡点「每次都允许发 <target>」（allow_standing）且赢得裁决后，
    // 把 (tool, target) 长期授权规则写到该会话所属 automation。target 从审批请求透传字段取，
    // 模型侧无任何入口（no-self-grant）。铸造失败（automation 不可解析/已归档）不影响本次放行。
    if (response === 'allow_standing' && !pending.request.details?.targetApp) {
      this.mintStandingGrantFromRequest(pending.request);
    }
    this.pendingPermissions.delete(id);
    noteCompanionApprovalSettlement({
      requestId: id,
      outcome: machineDenial === 'timeout' ? 'expired' : machineDenial === 'cancelled' ? 'cancelled' : 'answered',
      answer: approvalAnswerFromPermission(response),
    });
    pending.resolve(response, machineDenial, undefined, feedbackOverride);
    return 'resolved';
  }

  /** B4：从审批请求解析 target 并在其会话所属 automation 上铸造长期授权规则（幂等、fail-safe）。 */
  private mintStandingGrantFromRequest(request: PermissionRequest): void {
    const target = request.details?.standingGrantTarget;
    if (typeof target !== 'string' || !target) {
      logger.warn('allow_standing without a standing-grant target; nothing to mint', { tool: request.tool });
      return;
    }
    try {
      const minted = getSessionAutomationService().mintStandingGrant(
        request.sessionId ?? null,
        request.tool,
        target,
        Date.now(),
      );
      if (!minted) {
        logger.info('Standing grant not minted (no active automation for session)', { tool: request.tool });
      }
    } catch (err) {
      logger.warn('Standing grant mint failed', err);
    }
  }

  /**
   * 解除所有挂起的权限请求。新消息到达 / 取消时调用：挂起的权限 Promise 若一直无人
   * resolve，会让 await 在 requestPermission 上的 agentLoop 一直等待；交互审批没有 deny 超时，
   * 所以运行取消和会话切换必须经这里解除。
   * 统一以 'deny' 解除——安全侧默认不放行；模型在被拒后会按指令重新发起调用、重新弹卡。
   *
   * B2 取消收尾：停车挂起的审批必须同步 repo resolve('rejected')，否则取消后 DB 留下
   * 孤儿 pending 行、收件箱永远挂着一条无对应 run 的待批准。
   *
   * N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO：`skipBackgroundLanes` 让 run 收线清理只解除
   * 本 run 自己的（无 runId/agentId 身份）请求；后台任务/子代理 lane 的审批带着自己的
   * run 身份，消费它的那条 run 还活着，不能因为前台 run 结束就被机器拒绝。
   */
  drainPendingPermissions(response: PermissionResponse = 'deny', options?: { skipBackgroundLanes?: boolean }): void {
    if (this.pendingPermissions.size === 0) return;
    const skipBackgroundLanes = options?.skipBackgroundLanes === true;
    const entries = [...this.pendingPermissions.entries()];
    const drainable = skipBackgroundLanes
      ? entries.filter(([, entry]) => !hasBackgroundRunIdentity(entry.request))
      : entries;
    if (drainable.length === 0) {
      logger.info(`Skipped draining ${entries.length} pending background-lane permission(s) (owning run still alive)`, { response });
      return;
    }
    const count = drainable.length;
    const repo = this.getPendingApprovalRepo();
    for (const [id] of drainable) {
      noteCompanionApprovalSettlement({ requestId: id, outcome: 'cancelled' });
    }
    for (const [id, entry] of drainable) {
      if (entry.parked && repo) {
        try {
          const changes = repo.resolve({ id, status: 'rejected', feedback: 'run cancelled', resolvedAt: Date.now() });
          if (changes > 0) {
            approvalParkEvents.emit('resolved', { id, sessionId: entry.request.sessionId ?? null, status: 'rejected' });
          }
        } catch (err) {
          logger.warn(`Parked approval cancel-resolve failed for ${id}`, err);
        }
      }
      this.pendingPermissions.delete(id);
      // 宿主整岛 drain 会解除后台 lane 挂起的审批，而渲染层在 run 终态已保留带
      // runId/agentId 的卡：对每条被解除的请求发一条 resolved 的 permission_request，
      // 让渲染层用 dismissPermissionRequest 收卡，避免留下点击即 unknown_request 的死卡。
      try {
        this.onEvent({
          type: 'permission_request',
          data: { ...entry.request, resolved: true },
        });
      } catch (err) {
        logger.warn('Drained permission event could not be emitted; resolving cancelled anyway', err);
      }
      // 取消/新消息统一解除 ≠ 用户拒绝（N-PERMTRACE）。
      entry.resolve(response, 'cancelled');
      clearAttendedApprovalLive(id);
    }
    logger.info(`Drained ${count} pending permission(s)`, { response });
  }

  /**
   * 解除一条还挂着的审批。连接器界面放弃等待（notifications/cancelled）时用：
   * 机器取消，不是用户拒绝；界面收卡靠 resolved 且不带 decision。
   */
  cancelPendingRequest(id: string, options?: { withdrawal?: 'env-blocked-sibling' }): boolean {
    const entry = this.pendingPermissions.get(id);
    if (!entry) return false;
    if (options?.withdrawal === 'env-blocked-sibling' && entry.parked) return false;
    noteCompanionApprovalSettlement({ requestId: id, outcome: 'cancelled' });
    const repo = this.getPendingApprovalRepo();
    if (entry.parked && repo) {
      try {
        const changes = repo.resolve({ id, status: 'rejected', feedback: 'run cancelled', resolvedAt: Date.now() });
        if (changes > 0) {
          approvalParkEvents.emit('resolved', { id, sessionId: entry.request.sessionId ?? null, status: 'rejected' });
        }
      } catch (err) {
        logger.warn(`Parked approval cancel-resolve failed for ${id}`, err);
      }
    } else if (options?.withdrawal === 'env-blocked-sibling' && repo) {
      try {
        repo.deleteLiveToolApprovalMirror(id);
      } catch (err) {
        logger.warn(`Withdrawn approval mirror cleanup failed for ${id}`, err);
      }
    }
    this.pendingPermissions.delete(id);
    try {
      this.onEvent({
        type: 'permission_request',
        data: { ...entry.request, resolved: true },
      });
    } catch (err) {
      logger.warn('Cancelled permission event could not be emitted; resolving cancelled anyway', err);
    }
    entry.resolve('deny', 'cancelled', undefined, undefined, undefined, options?.withdrawal === 'env-blocked-sibling');
    clearAttendedApprovalLive(id);
    logger.info('Cancelled pending permission', { requestId: id, tool: entry.request.tool });
    return true;
  }

  /** 还有未裁决的请求吗（含后台 lane 的）。run 收线后据此决定岛要不要继续注册。 */
  hasPendingRequests(): boolean {
    return this.pendingPermissions.size > 0;
  }

  /**
   * 用户中途改向：只作废还挂着的交互审批卡。停车（无人值守）审批不动，
   * 解除语义与 drain 相同——机器取消，不是用户拒绝。
   */
  supersedeInteractivePendingApprovals(): void {
    const interactive = [...this.pendingPermissions.entries()].filter(([, entry]) => !entry.parked);
    for (const [id, entry] of interactive) {
      noteCompanionApprovalSettlement({ requestId: id, outcome: 'cancelled' });
      this.pendingPermissions.delete(id);
      try {
        this.onEvent({
          type: 'permission_request',
          data: { ...entry.request, resolved: true, decision: 'superseded' },
        });
      } catch (error) {
        logger.warn('Superseded permission event could not be emitted; resolving cancelled anyway', error);
      }
      entry.resolve('deny', 'cancelled', undefined, undefined, 'superseded');
      clearAttendedApprovalLive(id);
      noteSteerSuperseded(entry.request);
    }
  }

  /** B2: 懒取停车审批持久化仓库。注入优先（测试），否则回退 DB 单例（生产）。 */
  private getPendingApprovalRepo(): PendingApprovalRepository | null {
    if (this.injectedPendingApprovalRepo) return this.injectedPendingApprovalRepo;
    if (this.cachedPendingApprovalRepo) return this.cachedPendingApprovalRepo;
    try {
      const { getDatabase } = require('../services/core/databaseService') as typeof import('../services/core/databaseService');
      this.cachedPendingApprovalRepo = getDatabase().getPendingApprovalRepo();
      return this.cachedPendingApprovalRepo;
    } catch (err) {
      logger.warn('Pending approval repo unavailable, unattended approvals fall back to inline handling', err);
      return null;
    }
  }

  // Both close_agent and the member stop button abort the member's own controller.
  // The island also holds unrelated requests, so never drain it for a member stop.
  private bindMemberCancellation(request: PermissionRequest, pending: Promise<PermissionAskResult>): Promise<PermissionAskResult> {
    if (!request.agentId || !request.sessionId) return pending;
    const member = getSpawnGuard().get(request.agentId, { sessionId: request.sessionId });
    if (!member) return pending;
    const signal = member.abortController.signal;
    const cancel = () => this.cancelPendingRequest(request.id);
    if (signal.aborted) {
      cancel();
      return pending;
    }
    signal.addEventListener('abort', cancel, { once: true });
    return pending.finally(() => signal.removeEventListener('abort', cancel));
  }

  async requestPermission(
    request: OrchestratorPermissionRequest,
  ): Promise<PermissionAskResult> {
    const details = withUserRequestQuote(request.sessionId, connectorApprovalDetails(request), quoteAnchorAfterSteer(request.sessionId, request.sourceMessageId));
    const fullRequest: PermissionRequest = {
      ...request,
      type: details.connectorAccess ? 'mcp' : request.type,
      details,
      id: generatePermissionRequestId(),
      timestamp: Date.now(),
      ...(this.backgroundTaskLane ? { backgroundLane: true as const } : {}),
      ...(this.backgroundTask ? { backgroundTask: this.backgroundTask } : {}),
    };

    // details 里混着模型参数：同名键一律由 host 覆盖，防自报。
    delete fullRequest.details.alwaysAllow;
    if (canAlwaysAllow(fullRequest)) fullRequest.details.alwaysAllow = true;

    // 执行侧溯源（N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）：host 内部字段，只喂
    // 「Approval request raised」日志。fullRequest 是本方法新建的副本，在这里摘掉 origin，
    // 下面所有 emit（permission_request 事件）与落库（pending_approvals 载荷）就都带不走它。
    const origin = fullRequest.origin;
    const toolBatch = origin?.toolBatch;
    delete fullRequest.origin;
    const supersededReRequest = refuseSupersededReRequest(fullRequest, this.onEvent); if (supersededReRequest) return supersededReRequest;

    // 目录访问是信任边界扩权（新增一整个 Project Source），不受 devMode/autoApprove-by-level
    // 影响（那些开关是为读/写/执行类日常操作设的，不该顺带放行扩权决定）；也不论 attended/
    // unattended 一律走 B2 停车挂起——60s 内联对话框对"要不要新增一个目录的访问权"这种
    // 决策窗口太短。repo 不可用时（DB 未就绪/测试）才回退到下面的常规路径。
    if (request.type === 'directory_access') {
      const dirRepo = this.getPendingApprovalRepo();
      if (!dirRepo) {
        // fail-closed：扩权的失败方向不能是放行。回落常规路径的话，devModeAutoApprove
        // 会把「新增一个目录的访问权」顺带自动批了——那正是上面这段要挡住的事。
        logger.warn('[Permission] 停车台账不可用，directory_access 扩权请求按 fail-closed 拒绝');
        // N-PERMTRACE：机器按安全侧默认拒的，账本不许记成用户拒。
        return { approved: false, denialSource: 'fail-closed' };
      }
      return this.parkApproval(fullRequest, getPermissionLevel(request.type), dirRepo, 'directory_access');
    }

    const settings = this.getSettings();
    const permissionLevel = getPermissionLevel(request.type);
    const forceConfirm = request.forceConfirm === true;
    // 权限入口可见性：裁决树分叉前先留一张请求快照（type/forceConfirm/来源档），
    // 否则「为什么没走 X 分支」只能靠猜（2026-10-24 写授权 e2e 排查实证）。
    logger.debug('Permission request received', {
      type: request.type,
      tool: request.tool,
      forceConfirm,
      topology: this.getExecutionTopology(),
      path: request.details?.path ?? request.details?.filePath,
    });

    // 无人值守（async_agent）会话：连接器显式声明为只读的工具免交互审批直接放行。
    // 这条既有豁免须在停车前生效；否则读飞书日历/表格会被停车等人，无人值守 cron 永远跑不完
    // （真机 dogfood 2026-07-24 实证）。判据是我方 catalog 或原生工具 schema 声明。
    if (
      !forceConfirm
      && this.getExecutionTopology() === 'async_agent'
      && isUnattendedAllowedReadOnlyTool(request.tool, request)
    ) {
      logger.info(`[Unattended] Auto-approving declared read-only ${request.tool.startsWith('mcp__') ? 'MCP ' : ''}tool: ${request.tool}`);
      return { approved: true, approvalSource: 'unattended-readonly' };
    }

    // 无人值守会话（cron/heartbeat/channel）与语音派：审批先于任何自动批准判定，改为「停车挂起」，
    // 写 pending_approvals 等收件箱/会话卡任一入口应答（B2）。判据与权限档钳制同源
    // （markUnattendedSession）。repo 不可用时（DB 未就绪/测试）回退内联审批：有 UI 就等
    // 真人裁决，无 UI 仍按短超时 deny；两种情况都不能继续触发 devMode/autoApprove 自动放行。
    //
    // 语音派的 run 走同一条路（2026-07-26 真机）：D4 抬严的立论就是「用户在通话里
    // 手不在键盘上、眼睛不在 diff 上，这姿态等于无人值守」——既然这么判定，审批就不能
    // 要求他 60 秒内点一下。实测通话结束后 run 才请求审批，60s 必然超时自动拒绝，
    // 而迟到的点击又落进静默丢弃分支，用户只看到「失败」且毫无线索。
    // 判据与抬严同源（isLiveVoiceSession = 通话中 或 语音派的 run 还在飞）。
    const approvalTerminal = getPermissionModeManager().isUnattendedApprovalTerminal(fullRequest.sessionId);
    const detached = this.isDetachedRun();
    const unattended = getPermissionModeManager().isUnattendedSession(fullRequest.sessionId);
    const voice = getPermissionModeManager().isLiveVoiceSession(fullRequest.sessionId);

    // 请求侧留痕（N-SANDBOX-ESCALATE-CHMOD-SHAPE-FU1）：应答侧每个出口都有日志，请求侧
    // 此前一行都没有——「卡根本没被请求」与「请求了但没送到前端」无从区分。
    // delegate_task 后台 lane 与前台共用 sessionId，这条日志同时是 lane 归属的证据。
    logger.info('Approval request raised', {
      requestId: fullRequest.id,
      sessionId: fullRequest.sessionId ?? null,
      tool: request.tool,
      type: request.type,
      forceConfirm,
      // 返修 r2 的成因标记与结构化原因码一并留痕：定时任务写授权只放行
      // boundary-only 形态，真跑日志必须能直接核这三元组（Rework r3 证据要求）。
      forceConfirmBoundaryOnly: request.forceConfirmBoundaryOnly === true,
      reasonCode: request.reasonCode ?? null,
      // Full Access 仍弹卡的取证（N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU1）：
      // 一行日志点破「谁在问」——问了什么（脱敏命令摘要）、哪条规则（decisionTrace 的
      // <layer>:<rule>，截 8 条）、哪个 skill 边界、哪个执行器来源（desktop/subagent/...）。
      commandSummary: buildParkedArgsPreview(fullRequest) ?? null,
      decisionRuleIds: decisionRuleIdsFromTrace(fullRequest.decisionTrace),
      skillBoundary: origin?.skillBoundary ?? null,
      ledgerOrigin: origin?.ledgerOrigin ?? null,
      unattended,
      voice,
      approvalTerminal,
    });

    // 写授权放行（N-RESIDENT-SCHEDULE-KEEPALIVE-DAEMON-FU1）：用户在任务详情面板预授权过
    // 工作文件夹的 cron/heartbeat 会话，写文件夹内的 file_write/file_edit 直接放行——
    // ADR-083「后台继续」场景下壳已退出、没人能应答，不预授权就是整趟静默卡死。
    // 判定全在 cronWriteGrant（类型/forceConfirm 形态/来源/realpath 界内/保护路径），Bash
    // 与出界写照旧走下面的停车分支。类型门放在调用侧：非文件写请求不付这次异步查会话的代价。
    if (unattended && (request.type === 'file_write' || request.type === 'file_edit')) {
      const scheduleGrant = await approveByScheduleWriteGrant(request);
      if (scheduleGrant) {
        logger.info(
          `[Permission] Auto-approved via schedule write grant: ${request.type} for ${request.tool}`,
          { approvalSource: scheduleGrant.approvalSource, sessionId: fullRequest.sessionId },
        );
        return scheduleGrant;
      }
    }
    // 一键授权候选文件夹：停车前算好随载荷落库，收件箱卡据此出第三个按钮（守卫在 cronWriteGrant）。
    // 类型门放调用侧：非文件写请求不多让出一拍微任务（停车事件的同步时序不变）。
    const writeGrantFolder = unattended && (request.type === 'file_write' || request.type === 'file_edit')
      ? await writeGrantFolderForParking(request)
      : undefined;
    // cron/heartbeat/channel/语音派都走停车审批，24h backstop 只负责泄漏兜底；
    // 60s 终态仅保留给显式登记的旧兼容会话。
    const backgroundExactFile = hasBackgroundRunIdentity(fullRequest)
      && request.tool === 'browser_action.upload_file' && forceConfirm;
    if (detached || unattended || voice || backgroundExactFile) {
      const parkRepo = this.getPendingApprovalRepo();
      if (parkRepo) {
        const parkedGoalDenial = getDenialRegistry().refuseIfGoalDenied(fullRequest);
        if (parkedGoalDenial) return parkedGoalDenial;
        return this.parkApproval(
          fullRequest,
          permissionLevel,
          parkRepo,
          'tool_approval',
          detached
            ? 'degrade'
            : approvalTerminal
              ? 'unattended'
              : getPermissionModeManager().isUnattendedApprovalDegrade(fullRequest.sessionId) ? 'degrade' : 'backstop',
          writeGrantFolder,
        );
      }
    } else {
      if (!forceConfirm && this.isDevModeAutoApproveEnabled()) {
        logger.info(
          `[Permission] Machine-approved via devModeAutoApprove: ${request.type} for ${request.tool}`,
          { approvalSource: 'dev-auto-approve' },
        );
        return { approved: true, approvalSource: 'dev-auto-approve' };
      }

      if (!forceConfirm && settings.permissions.autoApprove[permissionLevel]) {
        return { approved: true, approvalSource: 'auto-approve-level' };
      }
    }

    const goalDenial = getDenialRegistry().refuseIfGoalDenied(fullRequest);
    if (goalDenial) return goalDenial;

    // 有审批 UI 的交互会话一直等待真人裁决；无 UI 的 headless 路径仍按 60s/5min
    // fail-closed，和 createCLIPermissionHandler 的 no-approval-ui 判据保持同一环境边界。
    // 交互路径的 30min 计时器只留泄漏诊断，不删除请求、不发 timeout 终态。
    const PERMISSION_TIMEOUT = isEditableTool(request.tool) ? EDITABLE_PERMISSION_TIMEOUT_MS : 60000;

    // 视图里按钮发起的审批（outsideAgentTurn）不挡这一轮，不停主轮的卡住时钟。
    const releaseHold = fullRequest.outsideAgentTurn === true ? () => {} : holdStallClock(fullRequest.sessionId);
    let settleWorkflowApproval = () => {};
    return this.bindMemberCancellation(fullRequest, new Promise<PermissionAskResult>((resolve) => {
      // 免超时是一个**可撤回**的决定，不是 t=0 那一次问出来就永久生效的结论。
      // 判据既要对空间（这条请求渲染得出卡片吗——见 hasApprovalUi 的入参），也要对时间：
      // companion 通道建链后固定到期、被 prune() 无条件拆除，而没有任何事件回来重判。
      // 停在 t=0 的 true 上，就等于这条 run 永久挂在一个两端都看不见的 tool call 上——
      // 比不接这个功能更糟（同样输入在没有 companion 时是到点 fail-closed 拒绝、run 继续）。
      // 所以按节拍重新问：有面就把 fail-closed 时钟清零，面没了就让它接着走完。
      // hasApprovalUi 读 SQLite、探测交互面时可能抛错，onEvent 和日志也可能失败。
      // 定时器回调没有上层异常处理，必须就地兜底以免 webServer 退出。
      let withoutUiMs = 0;
      let withUiMs = 0;

      /** 日志通道自己坏掉，也不能反过来把定时器回调炸掉。 */
      const safeWarn = (message: string, detail?: unknown): void => {
        try {
          logger.warn(message, {
            requestId: fullRequest.id,
            sessionId: fullRequest.sessionId,
            tool: request.tool,
            ...(detail === undefined ? {} : { detail }),
          });
        } catch { /* 留痕失败不值得再赔上一个进程 */ }
      };

      let mirrorRepo: PendingApprovalRepository | null = null;
      const settleMirror = (status: 'approved' | 'rejected', feedback: string | null): void => {
        clearAttendedApprovalLive(fullRequest.id);
        try {
          mirrorRepo?.resolve({ id: fullRequest.id, status, feedback, resolvedAt: Date.now() });
        } catch (error) {
          safeWarn('Attended approval ledger settlement failed', error);
        }
      };

      const settleTimedOut = (): void => {
        clearInterval(watchdog);
        this.pendingPermissions.delete(fullRequest.id);
        clearAttendedApprovalLive(fullRequest.id);
        noteCompanionApprovalSettlement({ requestId: fullRequest.id, outcome: 'expired' });
        settleMirror('rejected', 'attended approval timed out');
        safeWarn(`Timeout for ${request.type} on ${request.tool}, denying`);
        try {
          // 同一稳定 permission_request 事件做加法回传终态；renderer 以 host 结果为准，
          // 不复制 60s 计时器，也就不会把后台节流/切会话误判为已过期。
          this.onEvent({
            type: 'permission_request',
            data: { ...fullRequest, resolved: true, decision: 'timeout' },
          });
        } catch (error) {
          // 事件发不出去也必须把 Promise 解除：否则这条 run 照样永久挂着，
          // 正是这个 watchdog 本来要根治的病。
          safeWarn('Permission timeout event could not be emitted; resolving fail-closed anyway', error);
        }
        // N-PERMTRACE：超时无人应答 ≠ 用户拒绝。
        if (approvalTerminal && fullRequest.sessionId) {
          noteUnattendedApprovalTimeout(fullRequest.sessionId);
        }
        resolve({
          approved: false,
          denialSource: 'timeout',
          ...(approvalTerminal ? { message: UNATTENDED_APPROVAL_TIMEOUT } : {}),
        });
      };

      /** 没有面的一拍：推进 fail-closed 时钟，走满就解除。 */
      const advanceWithoutUi = (): void => {
        withoutUiMs += APPROVAL_UI_RECHECK_MS;
        if (withoutUiMs >= PERMISSION_TIMEOUT) settleTimedOut();
      };

      const watchdog = setInterval(() => {
        try {
          // A refresh may detach a run after this approval was already shown.
          // Move the same request into the durable inbox; do not auto-grant it.
          if (this.isDetachedRun()) {
            const repo = this.getPendingApprovalRepo();
            if (repo) {
              clearInterval(watchdog);
              this.pendingPermissions.delete(fullRequest.id);
              clearAttendedApprovalLive(fullRequest.id);
              void this.parkApproval(fullRequest, permissionLevel, repo, 'tool_approval', 'degrade').then(resolve, (error) => {
                safeWarn('Detached approval could not be parked; denying', error);
                if (!this.resolveParkedApproval(fullRequest.id, 'deny', undefined, 'fail-closed')) {
                  settleMirror('rejected', 'run cancelled');
                }
                resolve({ approved: false, denialSource: 'fail-closed' });
              });
              return;
            }
          }
          if (!this.hasApprovalUi(fullRequest)) { advanceWithoutUi(); return; }
          withoutUiMs = 0;
          withUiMs += APPROVAL_UI_RECHECK_MS;
          if (withUiMs < INTERACTIVE_PERMISSION_REMINDER_MS) return;
          withUiMs = 0;
          safeWarn(`Permission still pending after 30m for ${request.type} on ${request.tool}`);
        } catch (error) {
          // 探测失败 ≠ 有面。宣称有面而实际没有，正是这条 run 永久挂起的成因（本 PR 反复
          // 在修的「状态与事实不符」）；反过来最坏只是把一条本可批准的审批按 fail-closed
          // 拒掉——模型会重发、卡片会重弹，可恢复。所以往安全侧倒，并且必须留痕，
          // 否则下一个人只看得到「审批莫名其妙超时了」。
          safeWarn('Approval UI probe failed, treating this tick as no surface', error);
          advanceWithoutUi();
        }
      }, APPROVAL_UI_RECHECK_MS);

      this.pendingPermissions.set(fullRequest.id, {
        resolve: (response, machineDenial, updatedArgs, _message, attendedFeedback, skipAttendedMirrorSettlement) => {
          clearInterval(watchdog);
          recordHumanGrant(response, fullRequest, updatedArgs);
          if (skipAttendedMirrorSettlement) clearAttendedApprovalLive(fullRequest.id);
          else {
            settleMirror(
              isApproveResponse(response) ? 'approved' : 'rejected',
              attendedFeedback ?? (response === 'user_did_it' ? 'user did it themselves' : machineDenial === 'cancelled' ? 'run cancelled' : null),
            );
          }
          resolve(toAskResult(response, machineDenial, updatedArgs, response === 'user_did_it' ? NL_RULE_K2_TEXT.handbackDoneModelText(fullRequest.tool) : undefined));
        },
        request: fullRequest,
      });
      const foreignBackgroundIdentity = Boolean(fullRequest.agentId
        || (fullRequest.runId && fullRequest.runId !== toolBatch?.runId));
      const cancelEnvBlockedSibling = (recordCarryover: boolean) => {
        const cancelled = this.cancelPendingRequest(fullRequest.id, { withdrawal: 'env-blocked-sibling' });
        if (cancelled && recordCarryover) recordEnvBlockedSiblingCarryover({ toolBatch, request: fullRequest });
        return cancelled;
      };
      const toolBatchTrack = !fullRequest.backgroundLane && !fullRequest.backgroundTask && !foreignBackgroundIdentity
        ? trackEnvBlockedApprovalCancellation({
          toolBatch,
          requestId: fullRequest.id,
          cancel: () => cancelEnvBlockedSibling(true),
        })
        : 'untracked';
      const { id: requestId, sessionId, parentToolUseId, tool } = fullRequest;
      // The explicit legacy unattended terminal mode still times out without a ledger row.
      if (sessionId && parentToolUseId && !approvalTerminal) {
        try {
          const repo = this.getPendingApprovalRepo();
          if (repo) {
            const row = buildApprovalLedgerRow(fullRequest, permissionLevel, 'tool_approval', buildParkedArgsPreview(fullRequest));
            if (this.backgroundTaskLane) row.payload.backgroundLane = true;
            repo.insert(row);
            mirrorRepo = repo;
            markAttendedApprovalLive(requestId);
            logger.info('Attended approval mirrored to ledger', { requestId, sessionId, tool });
          }
        } catch (error) {
          safeWarn('Attended approval ledger insert failed', error);
        }
      }
      settleWorkflowApproval = beginWorkflowChildApproval(fullRequest);
      try {
        this.onEvent({ type: 'permission_request', data: fullRequest });
      } catch (error) {
        clearInterval(watchdog);
        this.pendingPermissions.delete(requestId);
        clearAttendedApprovalLive(requestId);
        settleMirror('rejected', 'run cancelled');
        throw error;
      }
      // A request that lost the registration race is still withdrawn immediately, but it was not
      // already live when the batch decision was made. It must ask again on resume rather than
      // minting carryover from a card the user never had a chance to inspect.
      if (toolBatchTrack === 'already-withdrawn') cancelEnvBlockedSibling(false);
    })).finally(() => { settleWorkflowApproval(); releaseHold(); });
  }

  /**
   * B2 停车挂起：无人值守会话的审批请求写入 pending_approvals，内存仍登记 Promise 但
   * 不设 60s 超时（改 24h 兜底防泄漏）。批准/拒绝走 resolveParkedApproval 裁决口。
   */
  private parkApproval(
    fullRequest: PermissionRequest,
    permissionLevel: string,
    repo: PendingApprovalRepository,
    kind: PendingApprovalKind = 'tool_approval',
    deadline: 'unattended' | 'backstop' | 'degrade' = 'backstop',
    writeGrantFolder?: string,
  ): Promise<PermissionAskResult> {
    const releaseHold = holdStallClock(fullRequest.sessionId);
    let settleWorkflowApproval = () => {};
    return this.bindMemberCancellation(fullRequest, new Promise<PermissionAskResult>((resolve) => {
      const unattendedDeadline = deadline === 'unattended';
      const degradeDeadline = deadline === 'degrade';
      const timeoutMs = unattendedDeadline
        ? INTERACTION_TIMEOUTS.PERMISSION
        : degradeDeadline
          ? INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE
          : INTERACTION_TIMEOUTS.PARKED_APPROVAL;
      const timeoutId = setTimeout(() => {
        if (degradeDeadline) {
          this.degradeParkedApproval(fullRequest, repo, timeoutMs);
          return;
        }
        logger.warn(
          unattendedDeadline
            ? `Unattended approval ${fullRequest.id} timed out, denying`
            : `Parked approval ${fullRequest.id} expired after 24h backstop, denying`,
        );
        const resolved = this.resolveParkedApproval(
          fullRequest.id,
          'deny',
          // 24h 兜底写中文闭场句（与重启收口 describeParkedApprovalClosure 同源同句），
          // renderer 精确匹配后按「未执行」呈现，不再给用户看英文的 parked-expired 文案。
          unattendedDeadline
            ? UNATTENDED_APPROVAL_TIMEOUT
            : PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h,
          'timeout',
        );
        if (resolved && unattendedDeadline && fullRequest.sessionId) {
          noteUnattendedApprovalTimeout(fullRequest.sessionId);
        }
      }, timeoutMs);

      // 预览先挂到 fullRequest 再登记内存条目：会话卡（permission_request 事件）与
      // listPendingRequests 快照拿的是同一个对象引用，只算一份。
      const argsPreview = buildParkedArgsPreview(fullRequest);
      if (argsPreview && !terminalApprovalPreviewText(fullRequest.tool, fullRequest.details.preview)) {
        fullRequest.argsPreview = argsPreview;
      }

      this.pendingPermissions.set(fullRequest.id, {
        parked: true,
        resolve: (response, machineDenial, _updatedArgs, message) => {
          clearTimeout(timeoutId);
          recordHumanGrant(response, fullRequest);
          resolve(toAskResult(response, machineDenial, undefined, response === 'user_did_it' ? NL_RULE_K2_TEXT.handbackDoneModelText(fullRequest.tool) : message));
        },
        request: fullRequest,
      });

      const row = buildApprovalLedgerRow(fullRequest, permissionLevel, kind, argsPreview, writeGrantFolder);
      try {
        repo.insert(row);
      } catch (err) {
        logger.warn(`Parked approval persist failed for ${fullRequest.id}`, err);
      }

      if (fullRequest.sessionId) {
        // 用户自己的聊天只是页面断线（detached）：卡仍在聊天原位，点通知回该会话（#3585），
        // 不能再写「到运行记录处理」把人指错地方（11-17 mini 真机）。无人值守/语音照旧。
        const modes = getPermissionModeManager();
        const ownChat = this.isDetachedRun()
          && !modes.isUnattendedSession(fullRequest.sessionId)
          && !modes.isLiveVoiceSession(fullRequest.sessionId);
        const noticeContext = modes.isFirstWakeSession(fullRequest.sessionId) ? 'first_wake' : ownChat ? 'approval' : resolveParkedNoticeContext(fullRequest.sessionId);
        try {
          // 停车口先发；同一条请求随后经 permission_request 事件再进落库通知口，
          // 同键去重，用户只看到这一条更具体的横幅。
          // N-PERM-NL-RULES-K2：handback 停车用专属文案（这一步要你亲手做，不是等你批准），
          // 优先于通用「需要授权」。
          notificationService.notifyNeedsInput({
            sessionId: fullRequest.sessionId,
            ...(fullRequest.handback
              ? { title: NL_RULE_K2_TEXT.notify.title, body: NL_RULE_K2_TEXT.notify.body(fullRequest.tool) }
              : { ...buildApprovalNotification(fullRequest.tool, noticeContext, fullRequest.sessionId), ...(noticeContext === 'role_wake' ? { context: noticeContext } : {}) }),
            tool: fullRequest.tool,
            dedupeKey: fullRequest.id,
          });
        } catch (err) {
          logger.warn('Parked approval notification failed', err);
        }
      }
      approvalParkEvents.emit('parked', {
        id: fullRequest.id,
        sessionId: fullRequest.sessionId ?? null,
        tool: fullRequest.tool,
        riskClass: row.payload.riskClass,
      });

      settleWorkflowApproval = beginWorkflowChildApproval(fullRequest);
      this.onEvent({ type: 'permission_request', data: fullRequest });
    })).finally(() => { settleWorkflowApproval(); releaseHold(); });
  }

  private degradeParkedApproval(request: PermissionRequest, repo: PendingApprovalRepository, timeoutMs: number): void {
    type Draft = Awaited<ReturnType<typeof import('./outboundDraft').prepareOutboundDraft>>;
    const stepDesc = buildBashApprovalDescription(request);
    const finish = (draft?: Draft) => {
      let outcome = this.tryResolveParkedApproval(
        request.id, 'deny', buildUnattendedDegradeFeedback(request.tool, timeoutMs, draft && (draft.payload.scheduledTaskName ?? ''), stepDesc), 'timeout', draft,
      );
      if (draft && outcome === 'storage_unavailable') {
        logger.warn('Unattended mail draft could not be saved', { requestId: request.id });
        draft = undefined;
        outcome = this.tryResolveParkedApproval(request.id, 'deny', buildUnattendedDegradeFeedback(request.tool, timeoutMs, undefined, stepDesc), 'timeout');
      }
      if (outcome !== 'resolved') return;
      if (draft) logger.info('Unattended mail draft created', { requestId: request.id, draftId: draft.id });
      else logger.warn(`Unattended parked approval ${request.id} unanswered, degrading to deny`);
      if (request.sessionId) noteUnattendedApprovalDenial(request.sessionId, {
        approvalId: request.id, tool: request.tool, ...(stepDesc ? { displayAction: stepDesc } : {}),
        argsPreview: request.argsPreview, requestedAt: request.timestamp,
        code: draft ? OUTBOUND_APPROVAL_DEGRADE.saved.code : UNATTENDED_APPROVAL_TIMEOUT,
      });
    };
    const modes = getPermissionModeManager();
    if (request.tool === 'mail_send' && modes.isUnattendedSession(request.sessionId)
      && modes.isUnattendedApprovalDegrade(request.sessionId)) {
      const pending = this.pendingPermissions.get(request.id);
      if (!pending) return;
      pending.expiringToDraft = true;
      void import('./outboundDraft')
        .then(({ prepareOutboundDraft }) => prepareOutboundDraft(repo, request.id, request.tool))
        .catch(() => {
          logger.warn('Unattended mail draft could not be prepared', { requestId: request.id, reason: 'draft_module_unavailable' });
          return undefined;
        })
        .then((draft) => {
          pending.expiringToDraft = false;
          finish(draft);
        });
    } else {
      finish();
    }
  }
}
