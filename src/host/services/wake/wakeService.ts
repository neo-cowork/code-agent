import { UNATTENDED_TRUST_NOTICE } from '../../../shared/unattendedTrust';
// ============================================================================
// WakeService — agent 自发挂起-续跑（self-wake）
// ============================================================================
// 挂起本身不占任何运行时资源：agent 调 sleep_until / wake_on / wake_on_event 后
// 本轮就结束了，等待期零 idle 成本。到点/条件满足由本服务的 tick 从 SQLite 台账里
// 捞出来，再把续跑提示词投递回原会话。
//
// 两条护栏（评审要求，缺一不可）：
//   ① 台账落 SQLite —— 重启后 pending 的醒来仍然会触发（迟到也送）；
//   ② 每会话唤醒配额 —— 挡住「醒来→又挂起→再醒来」的重试风暴和死循环。
// ============================================================================

import { randomUUID } from 'crypto';
import { AGENT_WAKE } from '../../../shared/constants/agent';
import { MCP_TIMEOUTS } from '../../../shared/constants/timeouts';
import type { Message } from '../../../shared/contract';
import {
  buildWakeResumePrompt,
  type AgentWakeRecord,
  type AgentWakeKind,
  type CreateAgentWakeInput,
} from '../../../shared/contract/agentWake';
import { projectInferenceHistory } from '../../context/inferenceHistory';
import { rehydrateModelOverrideFromSession } from '../../session/modelOverridePersistence';
import type { TaskManager } from '../../task/TaskManager';
import { getAuthService } from '../auth/authService';
import type { AgentWakeRepository } from '../core/repositories/AgentWakeRepository';
import { getDatabase, type StoredSession } from '../core/databaseService';
import { MailboxReplyPoll } from '../mailboxWaitReply/replyPoll';
import { createLogger } from '../infra/logger';

const logger = createLogger('WakeService');

export type WakeDeliverFn = (record: AgentWakeRecord) => Promise<void>;

export interface ParkWakeInput extends Omit<CreateAgentWakeInput, 'id' | 'createdAt'> {
  id?: string;
}

export type ParkWakeResult =
  | { ok: true; record: AgentWakeRecord }
  | { ok: false; reason: 'quota_exceeded'; used: number; limit: number };

interface HydratedWakeSession {
  session: StoredSession;
  persistedMessages: Message[];
  restoredMessageCount: number;
}

/**
 * 如果挂起时带了 MCP server 范围，先复用 resolveForegroundMcpToolScope 确保它们已连接；
 * 已消失或连不上的 server 只记明缺失 id，投递仍使用原始范围，不替换为其它 server。
 */
async function preconnectWakeMcpServers(record: AgentWakeRecord): Promise<string[]> {
  const scope = record.toolScope;
  const serverIds = scope?.allowedMcpServerIds;
  if (!serverIds?.length) return [];

  let missingMcpServerIds = serverIds;
  try {
    const { resolveForegroundMcpToolScope } = await import('../../mcp/foregroundMcpServers');
    await resolveForegroundMcpToolScope(scope);
    const { getMCPClient } = await import('../../mcp/mcpClient');
    const client = getMCPClient();
    // The user-config resolver skips built-in servers such as cua-driver. Connect
    // those only if already registered and explicitly named in the saved scope.
    const signal = AbortSignal.timeout(MCP_TIMEOUTS.FOREGROUND_PRECONNECT);
    await Promise.allSettled(serverIds.filter((serverId) => {
      const state = client.getServerState(serverId);
      return state && state.status !== 'error' && !client.isConnected(serverId);
    }).map((serverId) => client.ensureConnected(serverId, signal)));
    missingMcpServerIds = serverIds.filter((serverId) => !client.isConnected(serverId));
  } catch {
    // Connection discovery is best effort; it must never change the saved scope.
  }
  if (missingMcpServerIds.length > 0) {
    logger.warn('Wake MCP server unavailable', { id: record.id, sessionId: record.sessionId, missingMcpServerIds });
  }
  return missingMcpServerIds;
}

/** 同步读取会话持久化历史与工作目录（在临界区内调用，绝不 await）。 */
function readPersistedWakeSessionSync(session: StoredSession): HydratedWakeSession {
  const persistedMessages = getDatabase().getMessages(session.id);
  return { session, persistedMessages, restoredMessageCount: projectInferenceHistory(persistedMessages).length };
}

/** 同步检查会话是否已有活跃、排队或停泊的主 run（绝不 await）。 */
function getBusySessionReasonSync(
  tm: TaskManager,
  sessionId: string,
  inFlightSessions: ReadonlySet<string>,
): string | null {
  if (inFlightSessions.has(sessionId)) return 'wake_in_flight';
  if (tm.hasActivePrimaryRun(sessionId)) return 'active_primary_run';
  const startCheck = tm.canStartTask(sessionId);
  if (!startCheck.canStart) return startCheck.reason ?? 'session_not_idle';
  if (tm.getOrchestrator(sessionId)?.isProcessing()) return 'orchestrator_processing';
  const db = getDatabase();
  return db.isReady && !db.isDegradedMode() && db.getDurableRunRepository().hasActiveRootBySession(sessionId)
    ? 'durable_active_or_parked'
    : null;
}

/**
 * 默认投递：在同一个同步步骤内装载历史、工作目录并启动原会话的续跑。
 */
function defaultDeliver(
  record: AgentWakeRecord,
  tm: TaskManager,
  hydrated: HydratedWakeSession,
  missingMcpServerIds: string[],
): Promise<void> {
  if (!tm.setSessionContextIfIdle(record.sessionId, hydrated.persistedMessages)) {
    throw new Error(`Session ${record.sessionId} became busy before wake history hydration`);
  }

  const orchestrator = tm.getOrCreateCurrentOrchestrator(record.sessionId);
  if (!orchestrator) {
    throw new Error(`AgentOrchestrator not available for wake session ${record.sessionId}`);
  }
  if (hydrated.session.workingDirectory) {
    orchestrator.setWorkingDirectory(hydrated.session.workingDirectory, { syncWorkspaceServices: false });
  }
  rehydrateModelOverrideFromSession(hydrated.session);
  // 醒来是无人值守的续跑：与 cron agent 会话同档，审批走停车挂起而不是卡死在这里。
  orchestrator.setExecutionTopology('async_agent');
  const systemInstructions = [UNATTENDED_TRUST_NOTICE];
  if (missingMcpServerIds.length) {
    systemInstructions.push(
      `Selected connectors unavailable: ${JSON.stringify(missingMcpServerIds)}. If this prevents completing the task, explain that to the user instead of substituting another connector.`,
    );
  }
  return orchestrator.sendMessage(buildWakeResumePrompt(record), undefined, {
    mode: 'normal',
    inputSource: 'automation',
    disableAutoAgent: true,
    systemInstructions,
    toolScope: record.toolScope,
  });
}

export class WakeService {
  private timer: NodeJS.Timeout | null = null;
  private readonly deliverOverride: WakeDeliverFn | undefined;
  private readonly replyPoll: MailboxReplyPoll | undefined;
  private readonly now: () => number;
  private readonly inFlightSessions = new Set<string>();
  private readonly deferredWakes = new Map<string, Pick<AgentWakeRecord, 'sessionId' | 'kind'>>();

  constructor(
    private readonly repo: AgentWakeRepository,
    options: { deliver?: WakeDeliverFn; now?: () => number; replyPoll?: MailboxReplyPoll } = {},
  ) {
    this.replyPoll = options.replyPoll;
    this.deliverOverride = options.deliver;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * 挂起一次醒来。超配额直接拒绝并把用量说清楚——模型据此换策略，
   * 而不是对着一个含糊的失败继续重试。
   */
  park(input: ParkWakeInput): ParkWakeResult {
    const used = this.repo.countBySession(input.sessionId);
    if (used >= AGENT_WAKE.MAX_PER_SESSION) {
      logger.warn('Wake rejected: session quota exceeded', { sessionId: input.sessionId, used });
      return { ok: false, reason: 'quota_exceeded', used, limit: AGENT_WAKE.MAX_PER_SESSION };
    }
    const record = this.repo.insert({
      ...input,
      // 用 uuid 而不是「时间戳+序号」：同一毫秒里两个会话各自的 used 都是 0，
      // 拼出来会撞成同一个 id，INSERT OR REPLACE 直接把前一条吃掉（单测实测踩坑）。
      id: input.id ?? `wake_${randomUUID()}`,
      createdAt: this.now(),
    });
    logger.info('Wake parked', { id: record.id, kind: record.kind, sessionId: record.sessionId });
    return { ok: true, record };
  }

  /** 启动周期检查。重启后第一次 tick 就会把过期未投递的醒来补送出去。 */
  start(): void {
    if (this.timer) return;
    void this.replyPoll?.tick();
    this.timer = setInterval(() => {
      void this.replyPoll?.tick();
      void this.tick();
    }, AGENT_WAKE.TICK_INTERVAL_MS);
    this.timer.unref?.();
    logger.info('Wake service started', { pending: this.repo.listPending().length });
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 到点的醒来逐条投递（含此前因会话忙而挂起等待重投的 job/event 醒来）。任何一条失败不阻断其余条。 */
  async tick(): Promise<number> {
    const due = this.repo.listDueWakes(this.now());
    const tm = await this.waitForRuntime(due);
    if (!tm) return 0;
    let delivered = 0;
    for (const record of due) {
      if (await this.fire(record, tm)) delivered += 1;
    }
    return delivered;
  }

  /** 某个自动化任务跑完 —— 唤醒所有等它的会话。 */
  async onJobCompleted(jobId: string): Promise<number> {
    return this.fireTriggered(this.repo.listPendingByTrigger('job', jobId));
  }

  /** 某个具名事件发生 —— 唤醒所有等它的会话。 */
  async onEvent(eventName: string): Promise<number> {
    return this.fireTriggered(this.repo.listPendingByTrigger('event', eventName));
  }

  /** 会话被删除/放弃时把它挂着的醒来一起撤掉，别叫醒一个不存在的会话。 */
  cancelForSession(sessionId: string, kind?: AgentWakeKind): number {
    const cancelled = this.repo.cancelBySession(sessionId, kind);
    for (const [id, wake] of this.deferredWakes) {
      if (wake.sessionId === sessionId && (!kind || wake.kind === kind)) this.deferredWakes.delete(id);
    }
    return cancelled;
  }

  private async fireTriggered(records: AgentWakeRecord[]): Promise<number> {
    if (records.length === 0) return 0;
    // job/event 触发只有一次：立刻写 due_at，无论运行时未就绪、会话忙碌还是重启，后续 tick 都能接着重投。
    const dueAt = this.now();
    for (const record of records) {
      this.repo.markDue(record.id, dueAt);
    }
    const tm = await this.waitForRuntime(records);
    if (!tm) return 0;
    let delivered = 0;
    for (const record of records) {
      if (await this.fire(record, tm)) delivered += 1;
    }
    return delivered;
  }

  private async waitForRuntime(records: AgentWakeRecord[]): Promise<TaskManager | null> {
    if (records.length === 0) return null;
    const { getTaskManager } = await import('../../task');
    const tm = getTaskManager();
    const waitedMs = AGENT_WAKE.RUNTIME_READY_WAIT_MS;
    if (await tm.waitUntilReady(waitedMs)) return tm;

    logger.warn('Wake deferred: agent runtime not ready', {
      ids: records.map((record) => record.id),
      count: records.length,
      waitedMs,
    });
    return null;
  }

  private logDeferredOnce(record: AgentWakeRecord, reason: string): void {
    if (this.deferredWakes.has(record.id)) return;
    this.deferredWakes.set(record.id, { sessionId: record.sessionId, kind: record.kind });
    logger.info('Wake deferred: session busy', {
      id: record.id,
      kind: record.kind,
      sessionId: record.sessionId,
      reason,
    });
  }

  /**
   * 临界区严格同步（无 await）：状态确认 → 会话空闲判定 → markFired 原子抢占 → 装载历史与目录。
   * 忙碌会话不改行状态、不碰活历史；已投递的幂等由 markFired（status='pending'）裁决。
   */
  private async fire(record: AgentWakeRecord, tm: TaskManager): Promise<boolean> {
    let claimed = false;
    try {
      if (!this.canFire(record, tm)) return false;
      let session: StoredSession | null = null;
      let missingMcpServerIds: string[] = [];
      if (!this.deliverOverride) {
        session = this.getDeliverySession(record.sessionId);
        if (!session) return false;
        if (record.toolScope?.allowedMcpServerIds?.length) {
          missingMcpServerIds = await preconnectWakeMcpServers(record);
          // A turn, account change or session deletion can occur during preconnect.
          if (!this.canFire(record, tm)) return false;
          session = this.getDeliverySession(record.sessionId);
          if (!session) return false;
        }
      }

      const hydrated = session ? readPersistedWakeSessionSync(session) : undefined;
      if (this.repo.markFired(record.id, this.now()) === 0) return false;
      claimed = true;
      this.deferredWakes.delete(record.id);
      this.inFlightSessions.add(record.sessionId);
      // Invoke delivery before yielding; this also hydrates the live history synchronously.
      if (hydrated) await defaultDeliver(record, tm, hydrated, missingMcpServerIds);
      else await this.deliverOverride?.(record);
      logger.info('Wake delivered', {
        id: record.id,
        kind: record.kind,
        sessionId: record.sessionId,
        restoredMessages: hydrated?.restoredMessageCount ?? 0,
        toolScope: record.toolScope ?? null,
      });
      return true;
    } catch (err) {
      logger.warn('Wake delivery failed', { id: record.id, error: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      if (claimed) this.inFlightSessions.delete(record.sessionId);
    }
  }

  private getDeliverySession(sessionId: string): StoredSession | null {
    const db = getDatabase();
    if (!db.isReady) return null;
    // Null is the local-only owner, not a wildcard. Account-bound wakes stay
    // pending during auth restore or while a different account is signed in.
    const userId = getAuthService().getCurrentUser()?.id ?? null;
    const session = db.getSession(sessionId, { userId, includeDeleted: true });
    if (session?.isDeleted) {
      this.cancelForSession(sessionId);
      return null;
    }
    return session;
  }

  private canFire(record: AgentWakeRecord, tm: TaskManager): boolean {
    if (this.repo.get(record.id)?.status !== 'pending') {
      this.deferredWakes.delete(record.id);
      return false;
    }
    const reason = getBusySessionReasonSync(tm, record.sessionId, this.inFlightSessions);
    if (!reason) return true;
    this.logDeferredOnce(record, reason);
    return false;
  }
}

let singleton: WakeService | null = null;

export function getWakeService(): WakeService {
  if (!singleton) {
    singleton = new WakeService(getDatabase().getAgentWakeRepo(), { replyPoll: new MailboxReplyPoll() });
  }
  return singleton;
}
