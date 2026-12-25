// ============================================================================
// CloudRunLedger — 云端 run 账本（ADR-087 S1–S3）
// ============================================================================
// 账户只从注入的 accountResolver 来（缺省 = 绑定的 AuthService 已验证会话）；
// createRun 不收 accountId 参数，请求体里的用户字段进不到 account_id。
// runId / workspaceId 由账本铸造，写入后由 schema 触发器保不可变。
// 持久行与迁移之外，这里提供 admit / 配额 / FIFO 位置 / 提升 / 取消请求。
//
// 账户事实源用「authService 装载时注册」而不是本文件静态 import AuthService：
// 静态 import 会把 services/core barrel（configService 的 import 期 .env 副作用）
// 提前拉进潜在消费方的导入图，锁死 appPaths 的 userData 缓存，破坏
// databaseService.recovery.test 的 CODE_AGENT_DATA_DIR 契约。authService 本就
// 在暖图里，反向注册不新增任何边；没绑定时一律拒绝创建（fail-closed）。
// ============================================================================

import { boundCloudExecutions, CloudBudget, CloudBudgetError } from './cloudBudget';
import type { CloudBudgetBlock } from '../../../shared/contract/cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import { randomUUID } from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import {
  CLOUD_RUN_TRIGGERS,
  CloudRunAccountRequiredError,
  canTransitionCloudRunState,
  isTerminalCloudRunState,
  type CloudRunState,
  type CloudRunTrigger,
} from '../../../shared/contract/cloudRun';
import { CLOUD_RUN_MAX_IN_FLIGHT } from '../../../shared/constants';
import { createLogger } from '../infra/logger';
import {
  CloudRunRepository,
  type CloudRunRecord,
  type CloudRunTransitionRecord,
  type RegisteredCloudRunWorkspace,
} from '../core/repositories/CloudRunRepository';

const logger = createLogger('CloudRunLedger');

type CloudRunAccountResolver = () => string | null;

type CloudRunTransitionListener = (transition: CloudRunTransitionRecord) => void;

/** AuthService 的最小账户面：已验证会话才给得出账户 id。 */
interface CloudRunAccountSource {
  hasVerifiedSession(): boolean;
  getCurrentUser(): { id: string } | null;
}

let accountSource: CloudRunAccountSource | null = null;

/** AuthService 模块装载时注册自己（见 authService.ts 底部）。 */
export function bindCloudRunAccountSource(source: CloudRunAccountSource): void {
  accountSource = source;
}

/** ADR-087 合同 1：只有 hasVerifiedSession() 为真才给出账户 id；未绑定即拒绝。 */
function defaultAccountResolver(): string | null {
  const source = accountSource;
  if (!source?.hasVerifiedSession()) return null;
  return source.getCurrentUser()?.id ?? null;
}

interface CloudRunLedgerDeps {
  db: BetterSqlite3.Database;
  /** 缺省走已注册的 AuthService；测试注入替身。 */
  accountResolver?: CloudRunAccountResolver;
  /** 仓库层禁裸取当前时间（repositories grep 门），真钟缺省只落在这里。 */
  clock?: () => number;
}

interface CreateCloudRunInput {
  sessionId: string;
  trigger: CloudRunTrigger;
}

interface AdmitCloudRunInput extends CreateCloudRunInput {
  requestJson: string;
  clientMessageId?: string;
  /** ADR-087 S4B：通道幂等键；仅 trigger='channel' 合法，且 channel 行必须带。 */
  channelDeliveryId?: string;
}

export class CloudRunLedger {
  private readonly repository: CloudRunRepository;
  private readonly accountResolver: CloudRunAccountResolver;
  private readonly clock: () => number;
  private readonly listeners = new Set<CloudRunTransitionListener>();
  private canPromoteForProjection: (record: CloudRunRecord) => boolean = () => true;

  constructor(deps: CloudRunLedgerDeps) {
    this.budget = new CloudBudget(deps.db, deps.clock ?? Date.now, account => {
      if (this.blocked.has(account)) this.reconsider(account);
    });
    this.repository = new CloudRunRepository(deps.db, (account, operation) => this.budget.check(account, operation));
    this.accountResolver = deps.accountResolver ?? defaultAccountResolver;
    this.clock = deps.clock ?? Date.now;
  }

  private readonly budget: CloudBudget;
  private readonly blocked = new Map<string, { runId?: string; block: CloudBudgetBlock }>();
  private readonly resets = new Map<string, NodeJS.Timeout>();
  private resume?: (account: string) => void;

  recordUsage(executionId: string, usage: TokenUsage): void {
    this.budget.record(executionId, usage);
  }

  getBudget() {
    return this.budget.setting(this.requireAccountId());
  }

  saveBudget(expectedAccount: string, limit: number) {
    const account = this.requireAccountId();
    if (account !== expectedAccount) throw new CloudRunAccountRequiredError();
    const saved = this.budget.setting(account, limit);
    this.reconsider(account);
    return saved;
  }

  private reconsider(account: string): void {
    clearTimeout(this.resets.get(account));
    this.resets.delete(account);
    this.blocked.delete(account);
    this.resume?.(account);
    this.notifyQueue();
  }

  /** 无已验证账户即抛 CloudRunAccountRequiredError（稳定码 CLOUD_RUN_ACCOUNT_REQUIRED），一行不落。 */
  createRun(input: CreateCloudRunInput): CloudRunRecord {
    this.validateCreateInput(input);
    const accountId = this.requireAccountId();
    const now = this.clock();
    return this.repository.insertRun({
      runId: randomUUID(),
      accountId,
      sessionId: input.sessionId,
      trigger: input.trigger,
      workspaceId: `ws_${randomUUID()}`,
      now,
    });
  }

  admit(input: AdmitCloudRunInput) {
    this.validateCreateInput(input);
    if (!input.requestJson) throw new Error('Cloud run requestJson must be non-empty');
    // ADR-087「同一次触发来了两遍」：通道幂等键 (accountId, channelDeliveryId)。
    // 带 key 的 trigger 只许是 channel；channel 行没有 key 就无法去重，也拒绝。
    const channelDeliveryId = input.channelDeliveryId?.trim() || undefined;
    if (channelDeliveryId && input.trigger !== 'channel') {
      throw new Error('Cloud run channelDeliveryId is only valid with trigger channel');
    }
    if (input.trigger === 'channel' && !channelDeliveryId) {
      throw new Error('Cloud run trigger channel requires a non-empty channelDeliveryId');
    }
    const accountId = this.requireAccountId();
    const now = this.clock();
    const { record, duplicate, reclaimTransition } = this.repository.admitRun({
      runId: randomUUID(),
      accountId,
      sessionId: input.sessionId,
      trigger: input.trigger,
      workspaceId: `ws_${randomUUID()}`,
      requestJson: input.requestJson,
      clientMessageId: input.clientMessageId?.trim() || undefined,
      channelDeliveryId,
      maxInFlight: CLOUD_RUN_MAX_IN_FLIGHT,
      now,
    });
    const position = this.repository.getQueuePosition(
      record,
      now,
      CLOUD_RUN_MAX_IN_FLIGHT,
      this.canPromoteForProjection,
    );
    if (reclaimTransition) {
      logger.info('[CloudRunLedger] Reclaimed channel delivery through admission', {
        runId: record.runId,
        accountId: record.accountId,
        fromState: reclaimTransition.fromState,
        toState: reclaimTransition.toState,
      });
      this.notify(reclaimTransition);
    } else if (!duplicate && record.state === 'queued') {
      this.notifyQueue();
    }
    return { record, duplicate, position };
  }

  readByClientMessage(sessionId: string, clientMessageId: string) {
    const accountId = this.resolveAccountId();
    if (!accountId) return null;
    const record = this.repository.findByClientMessage(accountId, sessionId, clientMessageId);
    return record
      ? {
        record,
        position: this.repository.getQueuePosition(
          record,
          this.clock(),
          CLOUD_RUN_MAX_IN_FLIGHT,
          this.canPromoteForProjection,
        ),
      }
      : null;
  }

  readRun(runId: string) {
    const accountId = this.requireAccountId();
    const record = this.repository.getRunForAccount(runId, accountId);
    if (!record) return null;
    return {
      record,
      position: this.repository.getQueuePosition(
        record,
        this.clock(),
        CLOUD_RUN_MAX_IN_FLIGHT,
        this.canPromoteForProjection,
      ),
    };
  }

  /**
   * 排程方（cloudCronScheduler）要按「这本账当前解析出的账户」过滤到期行时读这里，
   * 与 admit 的账户同一事实源；不给任何调用方开「自带 accountId 进 admit」的口子。
   */
  resolveAccountId(): string | null {
    return this.accountResolver();
  }

  bindExecutionRunId(runId: string, executionRunId: string): CloudRunRecord {
    const bound = this.repository.bindExecutionRunId(runId, executionRunId, this.clock());
    boundCloudExecutions.add(executionRunId);
    return bound;
  }

  setWorkspacePath(runId: string, workspacePath: string, predecessorPath?: string): CloudRunRecord {
    return this.repository.setWorkspacePath(runId, workspacePath, this.clock(), predecessorPath);
  }

  recordWorkspaceSeed(runId: string, entries: ReadonlySet<string>): void {
    this.repository.recordWorkspaceSeed(runId, entries);
  }

  listSessionWorkspaces(accountId: string, sessionId: string): RegisteredCloudRunWorkspace[] {
    return this.repository.listSessionWorkspaces(accountId, sessionId);
  }

  /** Every registered run folder, across sessions and accounts. A name is never handed out twice. */
  listWorkspacePaths(): string[] {
    return this.repository.listWorkspacePaths();
  }

  requestCancel(runId: string): CloudRunRecord {
    return this.repository.requestCancel(runId, this.clock());
  }

  countInFlight(accountId: string): number {
    return this.repository.countInFlight(accountId);
  }

  listInFlightRuns(): CloudRunRecord[] {
    return this.repository.listInFlightRuns();
  }

  listQueuedAccountIds(): string[] {
    return this.repository.listQueuedAccountIds();
  }

  promoteNext(
    accountId: string,
    canPromote: (record: CloudRunRecord) => boolean = () => true,
    onBlocked?: (record: CloudRunRecord, block: CloudBudgetBlock) => void,
  ): CloudRunRecord | null {
    let candidate: CloudRunRecord | undefined;
    let promoted;
    try {
      promoted = this.repository.promoteNext(accountId, CLOUD_RUN_MAX_IN_FLIGHT, this.clock(), record => {
        if (!canPromote(record)) return false;
        candidate = record;
        return true;
      });
    } catch (error) {
      if (!(error instanceof CloudBudgetError)) throw error;
      const previous = this.blocked.get(accountId);
      this.blocked.set(accountId, { runId: candidate?.runId, block: error.block });
      const delay = (error.block.resetAt ?? 0) - this.clock();
      if (this.resume && delay > 0 && !this.resets.has(accountId)) {
        this.resets.set(accountId, setTimeout(() => this.reconsider(accountId), delay).unref());
      }
      this.notifyQueue();
      // Notify outside the transaction, once per blocked candidate and reason.
      if (candidate && (previous?.runId !== candidate.runId || previous.block.code !== error.block.code)) {
        onBlocked?.(candidate, error.block);
      }
      return null;
    }
    if (!promoted) return null;
    this.blocked.delete(accountId);
    this.notify(promoted.transition);
    return promoted.record;
  }

  /**
   * The reclaim a channel redelivery's admission performs, addressed by run ID: the row keeps its account,
   * run ID and delivery key, so (as with promotion) no verified session is needed. Null when not reclaimable.
   */
  reclaimChannelRun(runId: string): CloudRunRecord | null {
    const reclaimed = this.repository.reclaimChannelRun(runId, CLOUD_RUN_MAX_IN_FLIGHT, this.clock());
    if (!reclaimed) return null;
    logger.info('[CloudRunLedger] Reclaimed channel delivery by run ID', {
      runId,
      accountId: reclaimed.record.accountId,
      fromState: reclaimed.reclaimTransition.fromState,
      toState: reclaimed.reclaimTransition.toState,
    });
    this.notify(reclaimed.reclaimTransition);
    return reclaimed.record;
  }

  /** Return a channel claim before any turn starts. This edge is reserved for a missing reply callback. */
  deferUnstartedChannelRun(runId: string): void {
    const current = this.repository.getRun(runId);
    if (current?.trigger !== 'channel' || current.state !== 'running' || current.executionRunId !== null) return;
    const transition = this.repository.applyTransition({
      runId,
      fromState: 'running',
      toState: current.cancelRequestedAt === null ? 'queued' : 'cancelled',
      now: this.clock(),
    });
    this.notify(transition);
  }

  /** 合同迁移表是终态守卫的唯一事实源；这里只把拒绝原因说成可区分的两类。 */
  transition(runId: string, to: CloudRunState): CloudRunRecord {
    const current = this.repository.getRun(runId);
    if (!current) throw new Error(`Unknown cloud run: ${runId}`);
    if (!canTransitionCloudRunState(current.state, to)) {
      const reason = isTerminalCloudRunState(current.state)
        ? `run is terminal (${current.state})`
        : `illegal transition ${current.state} -> ${to}`;
      throw new Error(`Cloud run transition rejected for ${runId}: ${reason}`);
    }
    const transition = this.repository.applyTransition({
      runId,
      fromState: current.state,
      toState: to,
      now: this.clock(),
    });
    this.notify(transition);
    const updated = this.repository.getRun(runId);
    if (!updated) throw new Error(`Cloud run ${runId} disappeared after transition`);
    if (isTerminalCloudRunState(to) && updated.executionRunId) boundCloudExecutions.delete(updated.executionRunId);
    return updated;
  }

  /** 进程内订阅，返回退订函数。监听器在迁移提交之后收到通知。 */
  onTransition(listener: CloudRunTransitionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** seq 全序读口；重启后新实例无监听器，用 afterSeq 补读增量。 */
  listTransitions(afterSeq = 0): CloudRunTransitionRecord[] {
    return this.repository.listTransitions(afterSeq);
  }

  getRun(runId: string): CloudRunRecord | null {
    return this.repository.getRun(runId);
  }

  private validateCreateInput(input: CreateCloudRunInput): void {
    if (!input.sessionId) throw new Error('Cloud run sessionId must be non-empty');
    if (!(CLOUD_RUN_TRIGGERS as readonly string[]).includes(input.trigger)) {
      throw new Error(`Unsupported cloud run trigger: ${String(input.trigger)}`);
    }
  }

  private requireAccountId(): string {
    const accountId = this.accountResolver();
    if (typeof accountId !== 'string' || !accountId) {
      throw new CloudRunAccountRequiredError();
    }
    return accountId;
  }

  /** 迁移已提交：监听器抛错只 warn 留痕，绝不回滚、不中断其余监听器。 */
  private readonly queueListeners = new Set<() => void>();

  onQueueChange(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  /** 注册与 promoteNext 一致的准入就绪判定，使 ETA 模拟跳过回调未就绪的通道行。 */
  setPromotionEligibility(
    predicate: (record: CloudRunRecord) => boolean,
    resume?: (account: string) => void,
  ): void {
    this.resume = resume;
    this.canPromoteForProjection = predicate;
  }

  /** 通道回调就绪但槽位已满时主动刷新排队投影。 */
  refreshQueueProjection(): void {
    this.notifyQueue();
  }

  queuedSnapshot() {
    const accountId = this.resolveAccountId();
    if (!accountId) return [];
    const rows = this.repository.queuedSnapshot(accountId, this.clock(), CLOUD_RUN_MAX_IN_FLIGHT, this.canPromoteForProjection);
    const budgetBlock = this.blocked.get(accountId)?.block;
    return budgetBlock ? rows.map(row => ({ ...row, estimatedStartAt: undefined, budgetBlock })) : rows;
  }

  private notifyQueue(): void {
    for (const listener of [...this.queueListeners]) {
      try {
        listener();
      } catch (error) {
        logger.warn('[CloudRunLedger] queue listener failed after commit', error);
      }
    }
  }

  private notify(transition: CloudRunTransitionRecord): void {
    this.notifyQueue();
    for (const listener of [...this.listeners]) {
      try {
        listener(transition);
      } catch (error) {
        logger.warn(
          '[CloudRunLedger] onTransition listener threw after commit; transition stays committed',
          {
            runId: transition.runId,
            seq: transition.seq,
            toState: transition.toState,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }
  }
}

export function createCloudRunLedger(deps: CloudRunLedgerDeps): CloudRunLedger {
  return new CloudRunLedger(deps);
}
