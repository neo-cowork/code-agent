import { resolveParkedTask, watchParkedTask } from '../services/commandCenter/parkedTaskResult';
import { watchRestoredWake } from '../services/roleAssets/roleWakeStartupRecovery';
// ============================================================================
// 停车审批的重启收口（D0 上报的 host 根因，2026-07-27）
//
// 病灶：启动 hydrate 只对 kind='plan'/'launch' 做 orphan，tool_approval /
// directory_access / channel_pairing 没有任何启动收尾路径——重启后 DB 残留 pending 行被收件箱
// 渲染成可点按钮，点击落到已丢失的内存 pending 被静默丢弃（「批准点不动」现场）。
// 收件箱的 orphaned 灰态早已存在，缺的只是「谁在启动时打这个标」。
//
// N-PARKED-APPROVAL-SURVIVE-RESTART-RESUME（A′）：tool_approval 里满足存活判据的行不再
// 一刀切拒绝——保持 pending、标题改「重启前发起 · <tool>」、该会话的 durable run 停靠成
// waiting + guard_halt（不自动续跑）；批准走 parkedApprovalResume 从台账执行一次。
// 其余（超 24h / 参数不可恢复 / directory_access / channel_pairing）照旧 fail-closed 拒绝。
// ============================================================================

import type { Message } from '../../shared/contract';
import type { PendingApprovalRecord, ToolApprovalPayload } from '../../shared/contract/pendingApproval';
import { LAUNCH_EXPIRY_FEEDBACK_PREFIX, LAUNCH_RESTART_FEEDBACK_PREFIX } from '../../shared/constants/pendingApproval';
import { INTERACTION_TIMEOUTS } from '../../shared/constants';
import { getPlanApprovalGate } from './planApproval';
import { getSwarmLaunchApprovalGate } from './swarmLaunchApproval';
import { getDatabase } from '../services/core/databaseService';
import type { PendingApprovalRepository } from '../services/core/repositories/PendingApprovalRepository';
import type { DurableRunRepository } from '../services/core/repositories/DurableRunRepository';
import { RESTART_ORIGIN_PREFIX } from '../../shared/i18n/restartOriginPrefix';
import { createLogger } from '../services/infra/logger';
import {
  classifyParkedToolApprovalForSurvival,
  hasConsistentParkedApprovalRef,
  describeParkedApprovalClosure,
  parseParkedApprovalPayload,
} from './parkedApprovalSurvival';
import { closeSessionParkedRun, sessionHasPendingToolApproval } from './parkedApprovalRunClosure';
import { rejectLedgerToolApproval, type LedgerToolExecutionPorts } from '../runtime/ledgerToolExecution';

const logger = createLogger('ParkedApprovalHydration');

/** 停车挂起类审批的 kind 全集；plan/launch 各有自己的 gate hydrate，不在此列。 */
const PARKED_KINDS = ['tool_approval', 'directory_access', 'channel_pairing'] as const;

/**
 * 幸存行收件箱标题的「重启前发起 · 」前缀：标记与剥离共用同一常量，保证幂等（FB-599）。
 * 幸存行每次启动 hydrate 都会重写标题——存量行已带着上次重启的前缀，直接拼会一层层堆叠
 * （真实设备连续重启后出现「重启前发起 · 重启前发起 · … · Bash」）；标记前先剥掉打头的
 * 前缀串再补恰好一枚，displayTool 恒为「一枚前缀 + 工具名」。
 */
const RESTART_ORIGIN_PREFIX_RUN = new RegExp(
  `^(?:${RESTART_ORIGIN_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})+`,
);

interface ParkedApprovalHydrationDeps {
  /** 幸存判据要读会话台账；缺省（测试/DB 未就绪）时 tool_approval 一律按不可存活收口。 */
  loadSessionMessages?: (sessionId: string) => Message[] | null;
  /**
   * 会话工作目录解析（N-...-RESUME-FU1）：幸存行批准后要从台账重放执行，解析不出 cwd 的
   * 行在启动时就收口，不留「看着能点、点了被拒」的死卡。缺省直读会话记录
   * （getSession 不带 owner 过滤，与点击恢复的 resolveWorkingDirectory 同口径）。
   */
  resolveWorkingDirectory?: (sessionId: string) => string | null;
  /** 会话来源 kind（cron / heartbeat 的停车审批重启后作废）；缺省直读会话记录（同样不带 owner 过滤）。 */
  resolveSessionOriginKind?: (sessionId: string) => string | null;
  /**
   * 幸存行停靠用的 durable run 仓储（缺省走 getDatabase().getDurableRunRepository()）。
   * 显式注入只为让合同测试钉「guard_halt 停靠不进 listRecoverable」走真实 hydrate 入口。
   */
  durableRunRepository?: DurableRunRepository;
  /**
   * 被拒行的 denied 结果落台账用的持久化端口（缺省与点击路径 defaultPorts 同一持久化：
   * getDatabase().addMessage + crash-recovery 出处）。
   */
  persistToolMessage?: LedgerToolExecutionPorts['persistToolMessage'];
}

/**
 * 启动 hydrate 一站式：plan / launch 走各自 gate 的 attachPersistence（行为不变）；
 * tool_approval 按存活判据分流（幸存保持 pending 并标记「重启前发起」，其余按
 * expired_after_restart_24h / args_unavailable 收口）；directory_access /
 * channel_pairing 直接 fail-closed 拒绝。返回各类收尾计数（进启动日志）。
 */
export function hydrateApprovalGatesAtBoot(
  repo: PendingApprovalRepository,
  now: number = Date.now(),
  deps: ParkedApprovalHydrationDeps = {},
): { plan: number; launch: number; parked: number; survived: number } {
  const resolveSessionOriginKind = deps.resolveSessionOriginKind ?? defaultResolveSessionOriginKind();
  const plan = getPlanApprovalGate().attachPersistence(repo, now);
  // 必须先于 launch gate 的 attachPersistence：被作废的行不能再被它当 pending 载回内存。
  const { voided: voidedLaunches, expiredSessions } = voidUnattendedLaunchApprovals(repo, now, resolveSessionOriginKind);
  const launch = getSwarmLaunchApprovalGate().attachPersistence(repo, now);
  const loadSessionMessages = deps.loadSessionMessages ?? defaultLoadSessionMessages();
  const resolveWorkingDirectory = deps.resolveWorkingDirectory ?? defaultResolveWorkingDirectory();
  const parkSessionDurableRuns = (sessionId: string, at: number) => {
    let repository: DurableRunRepository | null = deps.durableRunRepository ?? null;
    if (!repository) {
      try {
        repository = getDatabase().getDurableRunRepository();
      } catch {
        return;
      }
    }
    parkSessionDurableRunsForApproval(repository, sessionId, at);
  };

  const persistToolMessage = deps.persistToolMessage ?? defaultPersistToolMessage;
  const getRunRepository = (): DurableRunRepository | null => {
    if (deps.durableRunRepository) return deps.durableRunRepository;
    try {
      return getDatabase().getDurableRunRepository();
    } catch {
      return null;
    }
  };

  const survivors: string[] = [];
  const survivingSessions = new Set<string>();
  // sessionId → 被收口审批里最早的 requestedAt；过期的团队启动审批也在这里收掉它停着的 run，
  // 否则 durable 恢复每次启动都会把这条 waiting run 当「等确认」再发一遍提醒。
  const closedSessions = new Map<string, number>(expiredSessions);
  let parked = 0;
  for (const row of repo.listByKindAndStatus('tool_approval', 'pending')) {
    const payload = parseParkedApprovalPayload(row.payloadJson);
    const sessionId = payload?.argsRef?.sessionId ?? payload?.sessionId ?? row.coordinatorId ?? null;
    const messages = sessionId ? loadSessionMessages(sessionId) : null;
    const originKind = sessionId ? resolveSessionOriginKind(sessionId) : null;
    const verdict = classifyParkedToolApprovalForSurvival({
      payload,
      sessionOriginKind: originKind,
      db: originKind === 'cron' ? repo.ledger : undefined,
      now,
      messages,
      // sessionId 都没有的行连台账都读不到（上面 messages=null 已判 args_unavailable）；
      // 这里传 null 而非 undefined：hydrate 是权威判定方，解析不出就要收口。
      workingDirectory: sessionId ? resolveWorkingDirectory(sessionId) : null,
    });
    if (verdict.survive) {
      survivors.push(row.id);
      if (verdict.wake) {
        watchRestoredWake(repo, row.id, verdict.wake.runId, (payload?.requestedAt ?? now) + INTERACTION_TIMEOUTS.PARKED_APPROVAL);
      }
      if (!verdict.wake && sessionId) {
        const deadline = (payload?.requestedAt ?? row.submittedAt) + INTERACTION_TIMEOUTS.PARKED_APPROVAL;
        watchParkedTask(repo, row.id, deadline, now, () => {
          const at = Date.now();
          try {
            if (!repo.resolve({ id: row.id, status: 'rejected', resolvedAt: at,
              feedback: 'Auto-rejected after restart: expired_after_restart_24h' })) return;
            void resolveParkedTask(repo, row, 'closed');
            const repository = getRunRepository();
            if (repository && !sessionHasPendingToolApproval(repo, sessionId)) {
              void closeSessionParkedRun(repository, sessionId, at, row.submittedAt);
            }
          } catch (error) {
            logger.warn('Could not expire restored approval', { reason: 'parked_expiry_failed', requestId: row.id, error });
          }
        });
      }
      markSurvivorRestartOrigin(repo, row, payload);
      if (sessionId) {
        survivingSessions.add(sessionId);
        parkSessionDurableRuns(sessionId, now);
      }
      continue;
    }
    const changes = repo.resolve({
      id: row.id,
      status: 'rejected',
      feedback: verdict.detail === 'working_directory_unavailable'
        ? `Auto-rejected after restart: ${verdict.reason} (session working directory unavailable)`
        : `Auto-rejected after restart: ${verdict.reason}`,
      resolvedAt: now,
    });
    parked += changes;
    if (changes > 0) void resolveParkedTask(repo, row, 'closed');
    if (changes > 0 && verdict.reason === 'run_ended_after_restart') {
      logger.warn('Voided parked approval of unattended run after restart', {
        requestId: row.id,
        sessionId,
        reason: 'run_ended_after_restart',
        originKind,
      });
    }
    // A button request ends with its card. It owns neither a root run nor a tool result.
    if (changes > 0 && sessionId && !payload?.outsideAgentTurn && hasConsistentParkedApprovalRef(payload)) {
      const requestedAt = payload?.requestedAt ?? row.submittedAt;
      closedSessions.set(sessionId, Math.min(closedSessions.get(sessionId) ?? requestedAt, requestedAt));
      // 台账可读且 toolCall 还悬空时补一条 denied 结果（rejectLedgerToolApproval 按稳定消息 id 幂等）。
      const toolCallId = payload?.argsRef?.toolCallId;
      if (messages && toolCallId) {
        const reason = describeParkedApprovalClosure(verdict.reason, verdict.detail);
        void rejectLedgerToolApproval(
          { persistToolMessage, now: () => now },
          { messages, toolCallId, sessionId, reason },
        ).catch((err: unknown) => logger.warn('Failed to write denied result for auto-rejected parked approval', {
          requestId: row.id,
          sessionId,
          reason: 'ledger_persist_failed',
          error: err instanceof Error ? err.message : String(err),
        }));
      } else if (sessionId) {
        logger.warn('Auto-rejected parked approval has no readable ledger; denied result not written', {
          requestId: row.id,
          sessionId,
          reason: messages ? 'tool_call_id_missing' : 'ledger_unreadable',
        });
      }
    }
  }
  // 旧版本遗留的 orphaned 行 + 竞态漏网的 pending 行统一兜底收口（幸存行排除在外）。
  parked += repo.rejectPendingAfterRestart('tool_approval', now, survivors).length;
  for (const kind of ['directory_access', 'channel_pairing'] as const) {
    parked += repo.rejectPendingAfterRestart(kind, now).length;
  }
  if (closedSessions.size > 0) {
    const runRepository = getRunRepository();
    if (runRepository) {
      for (const [closedSession, requestedAt] of closedSessions) {
        if (survivingSessions.has(closedSession)) continue;
        void closeSessionParkedRun(runRepository, closedSession, now, requestedAt);
      }
    } else {
      logger.warn('Durable run repository unavailable; parked runs not closed after approval rejection');
    }
  }
  if (plan + launch + parked + voidedLaunches > 0) {
    logger.warn(
      `Closed approvals from previous process: ${plan} plan(s) + ${launch} launch(es) + ${parked} rejected parked approval(s) + ${voidedLaunches} rejected launch(es) of ended unattended runs or older than 24h`,
    );
  }
  if (survivors.length > 0) {
    logger.warn(
      `Kept ${survivors.length} parked tool approval(s) pending across restart (approvable from the message ledger for 24h)`,
    );
  }
  collapseClosedRestartOriginStacks(repo);
  return { plan, launch, parked, survived: survivors.length };
}

/**
 * cron / heartbeat 的运行不跨重启续跑：它留下的团队启动审批再也没有等待者，载回内存只会
 * 在收件箱里变成一张点了也没人接的卡。启动时直接拒掉（与同来源的工具审批同一原因码）；
 * 任何来源超过 24h 的行同样拒掉，并把会话停着的 run 交给调用方收口（expiredSessions）；
 * 其余来源的 launch 行不动，交给 gate 的 attachPersistence 照旧载回 pending——载回的行
 * 没有等待者，收件箱不列、应答不投递，直到 durable 恢复用同一 id 重新发起。
 */
function voidUnattendedLaunchApprovals(
  repo: PendingApprovalRepository,
  now: number,
  resolveSessionOriginKind: (sessionId: string) => string | null,
): { voided: number; expiredSessions: Map<string, number> } {
  let voided = 0;
  const expiredSessions = new Map<string, number>();
  for (const row of repo.listByKindAndStatus('launch', 'pending')) {
    let sessionId: string | null = null;
    let requestedAt = row.submittedAt;
    try {
      const payload = JSON.parse(row.payloadJson) as { sessionId?: unknown; requestedAt?: unknown } | null;
      if (typeof payload?.sessionId === 'string') sessionId = payload.sessionId;
      if (typeof payload?.requestedAt === 'number') requestedAt = payload.requestedAt;
    } catch {
      // 读不出 payload 的行交给 gate 的 hydrate 按原样处理（它会 warn）。
    }
    const originKind = sessionId ? resolveSessionOriginKind(sessionId) : null;
    const unattended = originKind === 'cron' || originKind === 'heartbeat';
    // 与停车工具审批同一个 24h 存活窗口：超期的启动审批没人会再批，留着只会每次启动都冒一条「等你确认」。
    const expired = now - requestedAt >= INTERACTION_TIMEOUTS.PARKED_APPROVAL;
    if (!unattended && !expired) continue;
    const reason = unattended ? 'run_ended_after_restart' : 'expired_after_restart_24h';
    const changes = repo.resolve({
      id: row.id,
      status: 'rejected',
      // 过期行用启动审批超时的同一前缀，故意不带分钟数：会话历史卡显示「已作废」+「等待确认超时，因此没有派出任何
      // 团队成员。」，不是「已拒绝」+ 原因码，也不出现「44640 分钟内无人确认」这种读不懂的数。
      feedback: unattended ? LAUNCH_RESTART_FEEDBACK_PREFIX : `${LAUNCH_EXPIRY_FEEDBACK_PREFIX}more than 24 hours.`,
      resolvedAt: now,
    });
    voided += changes;
    if (changes > 0) {
      if (!unattended && sessionId) {
        expiredSessions.set(sessionId, Math.min(expiredSessions.get(sessionId) ?? requestedAt, requestedAt));
      }
      logger.warn('Voided team launch approval after restart', { requestId: row.id, sessionId, reason, originKind });
    }
  }
  return { voided, expiredSessions };
}

function collapseClosedRestartOriginStacks(repo: PendingApprovalRepository): void {
  for (const row of repo.listClosedToolApprovalsWithPrefixStack(RESTART_ORIGIN_PREFIX)) {
    try {
      const parsed = JSON.parse(row.payloadJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const payload = parsed as Partial<ToolApprovalPayload>;
      if (typeof payload.displayTool !== 'string') continue;
      const prefixRun = payload.displayTool.match(RESTART_ORIGIN_PREFIX_RUN)?.[0];
      if (!prefixRun || prefixRun === RESTART_ORIGIN_PREFIX) continue;
      const displayTool = `${RESTART_ORIGIN_PREFIX}${payload.displayTool.slice(prefixRun.length)}`;
      repo.updatePayloadJson(row.id, JSON.stringify({ ...payload, displayTool }));
    } catch (err) {
      logger.warn('Failed to collapse stacked restart origin on closed parked approval', {
        requestId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * 幸存行的收件箱标题：displayTool 标记为「重启前发起 · <tool>」（幂等，前缀恰一枚），
 * 其余 payload 原样保留。
 */
function markSurvivorRestartOrigin(
  repo: PendingApprovalRepository,
  row: PendingApprovalRecord,
  payload: Partial<ToolApprovalPayload> | null,
): void {
  const tool = payload?.displayTool ?? payload?.tool ?? '';
  const marked = `${RESTART_ORIGIN_PREFIX}${tool.replace(RESTART_ORIGIN_PREFIX_RUN, '')}`;
  try {
    // A claim by another host can land after the boot scan. Only update the title of the same pending snapshot.
    repo.ledger.prepare("UPDATE pending_approvals SET payload_json=? WHERE id=? AND status='pending' AND payload_json=?")
      .run(JSON.stringify({ ...payload, displayTool: marked }), row.id, row.payloadJson);
  } catch (err) {
    logger.warn(`Failed to mark surviving parked approval ${row.id}`, err);
  }
}

async function defaultPersistToolMessage(sessionId: string, message: Message): Promise<void> {
  getDatabase().addMessage(sessionId, message, { provenanceKind: 'crash-recovery' });
}

function defaultLoadSessionMessages(): (sessionId: string) => Message[] | null {
  return (sessionId: string) => {
    try {
      return getDatabase().getMessages(sessionId);
    } catch {
      return null;
    }
  };
}

/**
 * 与点击恢复（parkedApprovalResume 的 resolveWorkingDirectory）同口径：直读会话记录，
 * 不带 owner 过滤——owner-scoped 查询在重启后可能因当前 owner 不匹配而错失会话，
 * 把可执行的行误判成「没有工作目录」。查询失败同样按解析不出收口（fail-closed）。
 */
function defaultResolveWorkingDirectory(): (sessionId: string) => string | null {
  return (sessionId: string) => {
    try {
      return getDatabase().getSession(sessionId)?.workingDirectory || null;
    } catch {
      return null;
    }
  };
}

/**
 * 幸存行所属会话的 durable run 停靠（item 3）：waiting + guard_halt，让启动清扫把它当
 * 「显式停靠」走 listParkedForReclaim（resumeBlocked），绝不自动续跑（K2）。复用既有仓储
 * 路径（listActiveRunRoster → get → listPendingOperations → replaceRecoveryProjection，
 * owner/attempt fence 原样校验），不新增仓储方法。better-sqlite3 的异步方法体同步执行，
 * fire-and-forget 的写盘仍先于任何清扫 tick（清扫在 capabilityBootstrap 之后才起步）。
 */
function parkSessionDurableRunsForApproval(
  repository: DurableRunRepository,
  sessionId: string,
  now: number,
): void {
  void repository.listActiveRunRoster().then(async (roster) => {
    for (const entry of roster) {
      if (entry.sessionId !== sessionId) continue;
      try {
        const envelope = await repository.get(entry.runId);
        if (!envelope?.owner) continue;
        const pendingOperations = await repository.listPendingOperations(entry.runId);
        await repository.replaceRecoveryProjection({
          runId: entry.runId,
          attempt: envelope.attempt,
          expectedOwnerEpoch: envelope.owner.epoch,
          status: 'waiting',
          pendingOperations,
          interruptCause: 'guard_halt',
          autoResumeCount: envelope.autoResumeCount ?? 0,
          updatedAt: now,
        });
        logger.info('Parked durable run guarded for surviving approval', {
          runId: entry.runId,
          sessionId,
        });
      } catch (error) {
        logger.warn('Failed to park durable run for surviving approval', {
          runId: entry.runId,
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }).catch((error: unknown) => logger.warn('Failed to list durable run roster for surviving approval', {
    sessionId,
    error: error instanceof Error ? error.message : String(error),
  }));
}

/**
 * 兜底：权限响应找不到宿主（orchestrator 不在 / 内存 pending 已丢）时，
 * 把对应的停车审批行 fail-closed 拒绝，避免继续悬在收件箱。
 * 只认 PARKED_KINDS，不碰 plan/launch 行。返回是否真的收掉了一行。
 */
export function closeDeadParkedApproval(requestId: string, now: number = Date.now()): boolean {
  let repo: PendingApprovalRepository;
  try {
    repo = getDatabase().getPendingApprovalRepo();
  } catch {
    return false;
  }
  const row = PARKED_KINDS
    .flatMap((kind) => repo.listByKindAndStatus(kind, 'pending'))
    .find((record) => record.id === requestId);
  if (!row) return false;
  const changes = repo.resolve({
    id: requestId,
    status: 'rejected',
    feedback: 'Auto-rejected: owning run is no longer alive',
    resolvedAt: now,
  });
  if (changes > 0) {
    void resolveParkedTask(repo, row, 'closed');
    logger.warn('Parked approval rejected on dead resolve', { requestId, kind: row.kind });
    return true;
  }
  return false;
}

/** 会话来源 kind：与 defaultResolveWorkingDirectory 同口径（无 owner 过滤）；查询失败返回 null。 */
function defaultResolveSessionOriginKind(): (sessionId: string) => string | null {
  return (sessionId: string) => {
    try {
      return getDatabase().getSession(sessionId)?.origin?.kind ?? null;
    } catch {
      return null;
    }
  };
}
