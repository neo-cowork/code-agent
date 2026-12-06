// 指挥台任务空闲回收的「在等人」豁免：后台助手的提问还没答、或审批等待还没到上限，
// 都不算静默空闲。从 sessionCommandCenter 拆出（行为不变），回收链仍由它驱动。
import type { AgentEvent } from '../../../shared/contract';
import {
  SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS,
  resolveSessionCommandTaskApprovalWaitCapMs,
} from '../../../shared/constants/sessionCommandCenter';
import type { TaskManager } from '../../task/TaskManager';
import { hasLiveBackgroundQuestion } from '../../tools/utils/backgroundQuestionLedger';
import { createLogger } from '../infra/logger';

const logger = createLogger('SessionCommandCenter');

interface IdleSlot {
  workItemId: string;
  sessionId: string;
}

export class SessionTaskWaitHold {
  /** permission_request ids still unresolved on the agent event stream, per task. */
  private readonly pendingApprovalIdsByTask = new Map<string, Set<string>>();
  /** 本轮审批等待的起点（首张未答审批时刻）；审批清空即删，下一张重新计时。 */
  private readonly approvalWaitStartedAtByTask = new Map<string, number>();
  private readonly approvalWaitCapMs: number;
  private readonly manager: TaskManager;
  /** 事件集兜底放行时把该槽的空闲锚挪到此刻（槽账本的 touch）。 */
  private readonly touch: (slot: IdleSlot) => void;

  constructor(manager: TaskManager, touch: (slot: IdleSlot) => void) {
    this.manager = manager;
    this.touch = touch;
    this.approvalWaitCapMs = resolveSessionCommandTaskApprovalWaitCapMs(
      undefined,
      SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS,
    );
  }

  noteApprovalEvent(taskId: string, event: AgentEvent): void {
    if (event.type !== 'permission_request') return;
    const data = event.data as { id?: unknown; resolved?: unknown } | undefined;
    if (!data || typeof data.id !== 'string' || data.id.length === 0) return;
    const pending = this.pendingApprovalIdsByTask.get(taskId) ?? new Set<string>();
    if (data.resolved === true) pending.delete(data.id);
    else pending.add(data.id);
    if (pending.size === 0) {
      this.pendingApprovalIdsByTask.delete(taskId);
      // 本轮等待结束：下一张未答审批重新计时，不沿用旧起点。
      this.approvalWaitStartedAtByTask.delete(taskId);
    } else {
      this.pendingApprovalIdsByTask.set(taskId, pending);
      // 首张未答审批落下起点；并行第二张不挪动它（上限按「本轮等待」算）。
      if (!this.approvalWaitStartedAtByTask.has(taskId)) {
        this.approvalWaitStartedAtByTask.set(taskId, Date.now());
      }
    }
  }

  /**
   * Live orchestrator state wins when TaskManager can answer. The event set is
   * the fallback for a manager that does not expose the query (unit fakes).
   * A desktop approval does not emit a resolution event. When that wait ends,
   * start the idle window at this tick instead of at the original request.
   * 未答审批只豁免到等待上限（approvalWaitCapMs，默认 24h）：超过后豁免停止，
   * 空闲回收链照常 fail + cancel + 唤醒，审批卡不再无限占位。
   */
  shouldSkipIdleExpiry(slot: IdleSlot): boolean {
    if (hasLiveBackgroundQuestion(slot.workItemId)) return true;
    const waitMs = this.approvalWaitMs(slot.workItemId, Date.now());
    if (waitMs !== undefined) return waitMs < this.approvalWaitCapMs;
    if (!this.pendingApprovalIdsByTask.has(slot.workItemId)) return false;
    this.touch(slot);
    this.pendingApprovalIdsByTask.delete(slot.workItemId);
    return true;
  }

  /**
   * 该任务本轮审批等待已等多久；不在等审批 → undefined（并顺手清掉残留起点）。
   * 只从实时查询/事件集得知在等、却还没有起点时（观察晚了），以首次观察到的那拍起算。
   */
  approvalWaitMs(taskId: string, now: number): number | undefined {
    if (!this.taskAwaitsApproval(taskId)) {
      this.approvalWaitStartedAtByTask.delete(taskId);
      return undefined;
    }
    const startedAt = this.approvalWaitStartedAtByTask.get(taskId) ?? now;
    this.approvalWaitStartedAtByTask.set(taskId, startedAt);
    return now - startedAt;
  }

  taskAwaitsApproval(taskId: string): boolean {
    const live = this.liveApprovalPending(taskId);
    if (live !== null) return live;
    return (this.pendingApprovalIdsByTask.get(taskId)?.size ?? 0) > 0;
  }

  /** 任务落终态：本轮审批等待的起点随之作废。 */
  endApprovalWait(taskId: string): void {
    this.approvalWaitStartedAtByTask.delete(taskId);
  }

  clear(): void {
    this.pendingApprovalIdsByTask.clear();
    this.approvalWaitStartedAtByTask.clear();
  }

  private liveApprovalPending(taskId: string): boolean | null {
    const manager = this.manager as TaskManager & {
      hasPendingBackgroundPermission?(taskId: string): boolean;
    };
    if (typeof manager.hasPendingBackgroundPermission !== 'function') return null;
    try {
      return manager.hasPendingBackgroundPermission(taskId);
    } catch (error) {
      logger.warn('Failed to read whether a background task is waiting for approval', {
        taskId,
        reason: 'idle_timeout_approval_query_failed',
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
