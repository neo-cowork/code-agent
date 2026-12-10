// ============================================================================
// 改向作废登记（FB-3497）
// ============================================================================
//
// 用户中途改向（steer）时，被作废的交互审批卡按会话记一份：改向时刻 + 每张卡的操作指纹
// （工具名 + toolExecutor 算好的账本形参数 sha256，即 hashLedgerFormArgs；命令类再按「命令 + 执行位置」
// 记一份，模型重试时常只换一句步骤说明 description，命令本身不变，仍是同一个操作）。直到这个会话的
// 下一条用户消息到来之前：
//   - 同指纹的再次请求不出卡，按「已被你的新消息取代」机器取消，并告诉模型别再原样重试
//     （同 openai/codex 的做法：改向后到达的审批按 Abort 处理，不把一个「被拒」交给模型去重试）；
//   - 锚在改向之前那句话上的新卡，不再把那句话当「来自你的消息」引用。
// 下一条用户消息（再次改向或新一轮）清掉整条记录，用户说「还是删吧」之后同样的操作照常出卡。
// ============================================================================

import type { AgentEvent, PermissionAskResult, PermissionRequest } from '../../shared/contract';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { hashLedgerFormArgs } from './parkedApprovalSurvival';

const logger = createLogger('SteerSupersede');

/** 给模型的工具结果：这一步被用户的新消息取代、没有执行，不要原样再要。 */
const SUPERSEDED_RE_REQUEST_MODEL_TEXT = 'This action was not run: the user sent a newer message that replaced it. '
  + 'Do not request this same action again. Follow the user\'s latest message; if they still want it done, they will say so.';

interface SteerEntry {
  steeredAt: number;
  /** 无活跃 run 时改向会以这条消息起新一轮；新一轮的「下一条用户消息」清理认得它，不把自己清掉。 */
  steerMessageId?: string;
  /** 改向自己起的新一轮还未走到清理点（无 clientMessageId 时也能免清一次）。 */
  skipNextClear?: boolean;
  fingerprints: Set<string>;
}

const steers = new Map<string, SteerEntry>();

/**
 * 一个操作的指纹：工具名 + 账本形参数指纹；命令类另加「工具名 + 命令原文 + 执行位置」。
 * 2026-12-07 真跑：后台 run 被改向作废后 7 秒原样再要同一条 rm，参数里只有 description 从「删除第二个旧草稿」
 * 换成「重试删除第二个旧草稿」——只认全参数指纹就把它当成了另一个操作。
 * 两样都没有的请求（工具体内直发、无 tool call id）不参与。
 */
function fingerprintsOf(request: Pick<PermissionRequest, 'tool' | 'argsFingerprint' | 'details'>): string[] {
  const details = request.details as Record<string, unknown> | undefined;
  const command = typeof details?.command === 'string' ? details.command.trim() : '';
  return [
    ...(request.argsFingerprint ? [`${request.tool}:args:${request.argsFingerprint}`] : []),
    ...(command ? [`${request.tool}:command:${hashLedgerFormArgs({ command, sourceId: details?.sourceId, at: details?.relativePathWithinSource })}`] : []),
  ];
}

/** 一次改向开始：这个会话上一次改向的记录作废，从此刻重新记。 */
export function beginSteerSupersede(
  sessionId: string | null | undefined,
  steerMessageId?: string,
  options?: { startsNewTurn?: boolean },
): void {
  if (!sessionId) return;
  steers.set(sessionId, {
    steeredAt: Date.now(),
    ...(steerMessageId ? { steerMessageId } : {}),
    ...(options?.startsNewTurn ? { skipNextClear: true } : {}),
    fingerprints: new Set(),
  });
  logger.info('Steer recorded: approvals it voids are remembered until the next user message', { sessionId, steerMessageId: steerMessageId ?? null });
}

/** 当前会话是否正处在改向作废窗口内（用于无活跃前台轮次时同步作废并登记被撤回后台审批的指纹）。 */
export function hasActiveSteerSupersede(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && steers.has(sessionId));
}

/**
 * 改向作废了一张卡：记下它的操作指纹。各审批岛在作废时逐张调用。
 * 只记进已开始的改向（改向入口先 beginSteerSupersede）；没有改向在场的作废不留记录。
 */
export function noteSteerSuperseded(request: PermissionRequest): void {
  const entry = request.sessionId ? steers.get(request.sessionId) : undefined;
  if (!entry) return;
  const fingerprints = fingerprintsOf(request);
  for (const fingerprint of fingerprints) entry.fingerprints.add(fingerprint);
  if (fingerprints.length > 0) {
    logger.info('Steer superseded approval fingerprint recorded', {
      requestId: request.id,
      sessionId: request.sessionId,
      tool: request.tool,
      fingerprintCount: fingerprints.length,
    });
  }
}

/** 这个会话来了下一条用户消息：改向记录作废。改向本身起的那一轮（同一条消息）不算。 */
export function clearSteerSupersede(
  sessionId: string | null | undefined,
  userMessageId?: string,
  options?: { fromNewUserTurn?: boolean },
): void {
  if (!sessionId) return;
  const entry = steers.get(sessionId);
  if (!entry) return;
  if (entry.steerMessageId !== undefined && entry.steerMessageId === userMessageId) {
    entry.skipNextClear = false;
    return;
  }
  if (options?.fromNewUserTurn && entry.skipNextClear && userMessageId === undefined) {
    entry.skipNextClear = false;
    return;
  }
  steers.delete(sessionId);
}

/**
 * 改向之后同一操作又来要审批：不出卡，发一条已结算的 superseded 事件（步骤上显示「已被你的新消息
 * 取代」），按机器取消返回，并把「别原样再要」交给模型。
 */
export function refuseSupersededReRequest(
  request: PermissionRequest,
  emit: (event: AgentEvent) => void,
): PermissionAskResult | undefined {
  const entry = request.sessionId ? steers.get(request.sessionId) : undefined;
  if (!entry || !fingerprintsOf(request).some((fingerprint) => entry.fingerprints.has(fingerprint))) return undefined;
  logger.info('Re-request after steer blocked as superseded', {
    requestId: request.id,
    sessionId: request.sessionId,
    tool: request.tool,
    parentToolUseId: request.parentToolUseId ?? null,
    msSinceSteer: Date.now() - entry.steeredAt,
  });
  try {
    emit({ type: 'permission_request', data: { ...request, resolved: true, decision: 'superseded' } });
  } catch (error) {
    logger.warn('Superseded re-request event could not be emitted; denying anyway', error);
  }
  return { approved: false, denialSource: 'cancelled', message: SUPERSEDED_RE_REQUEST_MODEL_TEXT };
}

/** 审批卡引用用户原话的锚点：锚在改向之前那句话上就不引用（那句话已被改向取代）。 */
export function quoteAnchorAfterSteer(sessionId: string | undefined, anchorMessageId: string | undefined): string | undefined {
  const entry = sessionId ? steers.get(sessionId) : undefined;
  if (!sessionId || !entry || !anchorMessageId || anchorMessageId === entry.steerMessageId) return anchorMessageId;
  try {
    const anchor = getDatabase().getMessageById(sessionId, anchorMessageId);
    if (anchor && anchor.timestamp < entry.steeredAt) {
      logger.info('Approval card quote dropped: its message predates a steer', { sessionId, anchorMessageId });
      return undefined;
    }
  } catch (error) {
    logger.warn('Steer quote check unavailable; keeping the anchor', { sessionId, error: String(error) });
  }
  return anchorMessageId;
}
