// ============================================================================
// cronActionExecutor - CronJobAction 分发执行（自 cronService.ts 拆出）
// ============================================================================

import { exec } from 'child_process';
import { promisify } from 'util';
import type { CronExecutionTrigger, CronJobAction, CronJobDefinition, DemonstrationAction } from '../../shared/contract/cron';
import { readWakeSkipFromResult } from '../../shared/cronRunLedger';
import { executeCronAgentAction } from './cronAgentAction';
import type { CronResultDeliverySkip } from './cronResultDelivery';
import { attachCronRunCost, createCronRunCostMeterForExecution, markWakeFlatFee } from './cronRunCostMeter';

const execAsync = promisify(exec);

export interface ExecuteCronActionDeps {
  loadJob: (jobId: string) => CronJobDefinition | undefined;
  updateJob: (jobId: string, updates: Partial<Omit<CronJobDefinition, 'id' | 'createdAt'>>) => Promise<CronJobDefinition | null>;
  deliverCronResult: (definition: CronJobDefinition, result: unknown, executionId?: string, gate?: CronResultDeliverySkip) => Promise<void>;
  recordExecutionSessionId: (jobId: string, executionId: string, sessionId: string) => Promise<void>;
  executeDemo: (
    definition: CronJobDefinition,
    action: DemonstrationAction,
    executionId: string,
    record: (id: string) => Promise<void>,
    tick?: number,
  ) => Promise<unknown>;
}

export async function executeCronAction(
  deps: ExecuteCronActionDeps,
  definition: CronJobDefinition,
  action: CronJobAction,
  timeout?: number,
  executionId?: string,
  eventPayloadBlock?: string,
  // 事件 run 的 trigger（N-TRIGGER-OBSERVE-ACTION-CONTRACT-DESIGN）：agent 分支据此把
  // host 绑定的回复目的地登记进会话；其余分支不消费。
  eventTrigger?: CronExecutionTrigger,
  tick?: number,
): Promise<unknown> {
  switch (action.type) {
    case 'demonstration':
      if (!executionId) throw new Error('DEMO_REQUIRED');
      return deps.executeDemo(definition, action, executionId,
        id => deps.recordExecutionSessionId(definition.id, executionId, id), tick);
    case 'shell': {
      const { stdout, stderr } = await execAsync(action.command, {
        cwd: action.cwd,
        env: { ...process.env, ...action.env },
        timeout: timeout || 60000,
      });
      return { stdout, stderr };
    }

    case 'tool': {
      throw new Error('unsupported_action');
    }

    case 'agent': {
      return executeCronAgentAction({
        loadJob: (jobId) => deps.loadJob(jobId),
        updateJob: (jobId, updates) => deps.updateJob(jobId, updates),
        deliverCronResult: (job, result, execId, gate) => deps.deliverCronResult(job, result, execId, gate),
        recordSessionId: (execId, sessionId) => deps.recordExecutionSessionId(definition.id, execId, sessionId),
      }, definition, action, executionId, eventPayloadBlock, timeout, eventTrigger);
    }

    case 'webhook': {
      const response = await fetch(action.url, {
        method: action.method,
        headers: action.headers,
        body: action.body ? JSON.stringify(action.body) : undefined,
      });
      return { status: response.status, body: await response.text() };
    }

    case 'ipc': {
      throw new Error('unsupported_action');
    }

    case 'memory-consolidation': {
      // Internal maintenance: file truth + SQLite mirror are one lifecycle change.
      const { consolidateLightMemory } = await import('../lightMemory/consolidation');
      const { getDatabase } = await import('../services/core/databaseService');
      const report = await consolidateLightMemory({
        dryRun: action.dryRun ?? false,
        db: getDatabase(),
      });
      console.error(
        `[CronService] Memory consolidation ${report.applied ? 'applied' : 'no-op'}`
        + ` (dryRun=${report.dryRun}, triggered=${report.triggered}, actions=${report.actions.length}): ${report.reason}`,
      );
      return report;
    }

    case 'role-wake': {
      // 角色主动性：cadence 到点 → 完整醒来循环（内部文档）
      const { wakeRole } = await import('../services/roleAssets/roleProactivity');
      const { requireUnpausedWakeResult } = await import('../services/roleAssets/wakeRunGuard');
      const wakeStartedAt = new Date().toISOString();
      // 只计量不设闸：role-wake 历史上不吃 maxRunBudget（本单不扩权），外层闸仍是全局预算池。
      const costMeter = createCronRunCostMeterForExecution(undefined, executionId);
      const wakeResult = await costMeter.run(() => wakeRole(action.roleId, 'cadence', { executionId })).then(requireUnpausedWakeResult).catch((error: unknown) => {
        attachCronRunCost(error, costMeter);
        throw error;
      });
      const lost = readWakeSkipFromResult(wakeResult)?.info?.connectorIds;
      if (lost?.length) await (await import('./cronConnectorLost')).recordCronConnectorLost(definition, lost, Date.now, { notify: true });
      const wakeCostUsd = costMeter.getCostUsd();
      console.error(
        `[CronService] Role wake ${wakeResult.status}`
        + ` (role=${wakeResult.roleId}, decision=${wakeResult.decision ?? '-'}, session=${wakeResult.sessionId ?? '-'})`
        + ` startedAt=${wakeStartedAt} completedAt=${new Date().toISOString()}`
        + (wakeResult.skipReason ? `: ${wakeResult.skipReason}` : ''),
      );
      return wakeCostUsd > 0 ? { ...wakeResult, costUsd: wakeCostUsd } : markWakeFlatFee(wakeResult);
    }

    default:
      throw new Error(`Unknown action type`);
  }
}
