import type { Router } from 'express';
import type { DurableRunReadService } from '../../host/app/durableRunReadService';
import type { RunRegistry } from '../../host/runtime/runRegistry';
import { CANCELLATION_TIMEOUTS } from '../../shared/constants';
import { getTaskManager } from '../../host/task/TaskManager';
import { getBackgroundTaskManager } from '../../host/session/backgroundTaskManager';
import { requestBackgroundRowStop } from '../../host/session/backgroundSettlementHold';
import { recordDesktopStop } from '../../host/session/desktopStopNote';
import { drainForegroundPermissionIsland } from '../foregroundPermissionRegistry';
import { AgentCancelBodySchema } from './agentBodySchemas';
import { isDurableTerminalNativeControl } from './agentDurableRouteLifecycle';

export async function waitForCancelSettlement(input: {
  runId: string;
  sessionId: string;
  runRegistry: RunRegistry;
  readService?: DurableRunReadService;
  timeoutMs: number;
  pollMs: number;
}): Promise<'settled' | 'timeout'> {
  const deadline = Date.now() + input.timeoutMs;
  while (Date.now() < deadline) {
    if (!input.runRegistry.get(input.runId)) {
      return 'settled';
    }
    if (input.readService) {
      const terminal = await isDurableTerminalNativeControl({
        readService: input.readService,
        runRegistry: input.runRegistry,
        runId: input.runId,
        sessionId: input.sessionId,
      });
      if (terminal) {
        return 'settled';
      }
    }
    await new Promise((resolve) => setTimeout(resolve, input.pollMs));
  }
  return input.runRegistry.get(input.runId) ? 'timeout' : 'settled';
}

/**
 * 没有可取消的目标时，凭 durable 事实区分「旧 run 已不存在」和「旧 run 还在、只是本进程接不了手」
 * （例如崩溃进程的租约还没过期）。证明不了任何一种（没有 readService / sessionId、runId 对不上最新
 * 一条、读取口径不是 durable 优先、会话上还有活 handle）就不给 code。读取失败原样抛出。
 */
async function readNoTargetCancelCode(input: {
  readService?: DurableRunReadService;
  runRegistry: RunRegistry;
  runId?: string;
  sessionId?: string;
}): Promise<'NO_ACTIVE_RUN' | 'RUN_STILL_ACTIVE' | undefined> {
  const { readService, runRegistry, runId, sessionId } = input;
  if (!sessionId || !readService) return undefined;
  const view = await readService.readNativeControl(sessionId, () => {
    const legacy = runRegistry.getBySessionId(sessionId);
    return {
      runId: legacy?.context.runId,
      status: legacy ? 'running' : 'idle',
      engine: { kind: 'native' },
    };
  });
  if (view.source === 'durable') {
    if (!view.terminal) return 'RUN_STILL_ACTIVE';
    if (runId) return view.runId === runId ? 'NO_ACTIVE_RUN' : undefined;
    // 会话最新一条可能是已结束的子 run，仍有根 run 占着发送入口。
    const hasActiveRoot = await readService.hasActiveSessionRoot(sessionId);
    if (hasActiveRoot === undefined) return undefined;
    return hasActiveRoot ? 'RUN_STILL_ACTIVE' : 'NO_ACTIVE_RUN';
  }
  // legacy 视图只有在 durable 优先读取下才等于「确实没有 durable 行」。
  return readService.policy.durableReadPreference && view.status === 'idle' ? 'NO_ACTIVE_RUN' : undefined;
}

export function registerAgentCancelRoute(
  router: Router,
  runRegistry: RunRegistry,
  getReadService?: () => DurableRunReadService | undefined,
  onRecoveredWaitingCancelled?: (input: { runId: string; sessionId: string }) => void,
): void {
  router.post('/cancel', async (req, res) => {
    const parsedBody = AgentCancelBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid cancel target', code: 'INVALID_PAYLOAD' });
      return;
    }
    const { runId, sessionId, abandonParked, backgroundStopAt, origin } = parsedBody.data;
    const backgroundStop = backgroundStopAt !== undefined;
    const rowStop = backgroundStop && sessionId
      ? requestBackgroundRowStop({ manager: getBackgroundTaskManager(), registry: runRegistry, sessionId, backgroundedAt: backgroundStopAt, runId })
      : undefined;
    if (backgroundStop && !rowStop) {
      res.json({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
      return;
    }
    const target = rowStop ? rowStop.target : runRegistry.resolve({ runId, sessionId });
    // Web 主链的前台 run 只在 RunRegistry，TaskManager 看不到它——会话的后台委派任务/子代理
    // 必须在这里同步发出 abort（idle 前台时 target 为空，也不能因此漏停后台）。
    const stopSessionId = target?.context.sessionId ?? sessionId;
    const backgroundSettled = stopSessionId
      ? getTaskManager().cancelSessionBackgroundWork(stopSessionId)
      : Promise.resolve();
    if (!target) {
      // 后台 abort 已发出，再整岛收回该会话还挂着的审批卡：被停的子代理正卡在审批 Promise 上，
      // 不收回它就既收不了线（拖满 settle 等待），卡也一直留着、点了也只会撞上已取消的锁。
      if (stopSessionId) drainForegroundPermissionIsland(stopSessionId);
      await backgroundSettled;
      if (origin && stopSessionId) await recordDesktopStop(stopSessionId);
      if (rowStop?.pending) {
        res.status(202).json({ message: 'cancel_requested', code: 'CANCEL_REQUESTED', runId: rowStop.runId, sessionId });
        return;
      }
      // 恢复成 waiting 的 durable run 没有 handle，resolve() 查不到；不兜底的话
      // 路由只会回 "No active agent"，run 永远到不了终态，同一会话也起不了新 run。
      // 前台重复 Stop 保留 user_stop 的「继续」。显式放弃和后台行 Stop 可终态化匹配的停靠 run。
      const recovered = rowStop && !rowStop.runId ? undefined : await runRegistry.terminalRecoveredWaitingRun(
        { runId: rowStop?.runId ?? runId, sessionId },
        undefined,
        { abandonParked: backgroundStop || abandonParked === true },
      );
      if (recovered) {
        if (!recovered.joined) onRecoveredWaitingCancelled?.({ runId: recovered.runId, sessionId: recovered.sessionId });
        res.json({ message: 'Cancelled', runId: recovered.runId, sessionId: recovered.sessionId });
        return;
      }
      // message 文案不变；调用方（SessionConflictCard）按 code 分流，不按文案。
      const code = await readNoTargetCancelCode({
        readService: getReadService?.(),
        runRegistry,
        runId: rowStop?.runId ?? runId,
        sessionId,
      });
      if (code) {
        res.json({ message: 'No active agent to cancel', code });
        return;
      }
      const ambiguous = !runId && !sessionId && runRegistry.size > 1;
      res.status(ambiguous ? 409 : 200).json({
        message: ambiguous
          ? 'runId or sessionId is required when multiple runs are active'
          : 'No active agent to cancel',
        ...(ambiguous ? { code: 'RUN_TARGET_REQUIRED' } : {}),
      });
      return;
    }

    await target.cancel('user');
    drainForegroundPermissionIsland(target.context.sessionId, { keepRegistered: true });
    await backgroundSettled;

    // Honest response: only claim "Cancelled" after the run left the active set
    // (registry unregister) or durable facts report terminal. Primary consumer
    // (renderer cancel) optimistically clears UI on invoke success — waiting for
    // real settlement keeps that contract truthful. On timeout return
    // cancel_requested so callers can keep polling instead of being lied to.
    const settlement = await waitForCancelSettlement({
      runId: target.context.runId,
      sessionId: target.context.sessionId,
      runRegistry,
      readService: getReadService?.(),
      timeoutMs: CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT,
      pollMs: CANCELLATION_TIMEOUTS.ROUTE_SETTLE_POLL,
    });
    if (origin) await recordDesktopStop(target.context.sessionId);

    if (settlement === 'settled') {
      res.json({
        message: 'Cancelled',
        runId: target.context.runId,
        sessionId: target.context.sessionId,
      });
      return;
    }

    res.status(202).json({
      message: 'cancel_requested',
      code: 'CANCEL_REQUESTED',
      runId: target.context.runId,
      sessionId: target.context.sessionId,
    });
  });
}
