// ============================================================================
// CloudChannelRun — 通道入站 ↔ 云端 run 账本的生产装配（ADR-087 S4B）
// ============================================================================
// 只在 web 服务模式（agent.ts 以 isWebServiceMode() 把关）调用 wireChannelCloudRun：
// 1) 往 host/channels 注册 ChannelCloudRunPort（admit 走 ledger.admit(trigger
//    channel)，settle 走 runtime.settle，waitForSettled 订阅账本迁移）；
// 2) 返回 executeChannelRun 交给 CloudRunRouteRuntime——提升起的 channel 行
//    从 request_json 还原载荷后经桥的 runAdmittedChannelTurn 执行。
// 3) 启动扫描打断的 channel 行（onChannelRunInterrupted）等通道重连后经桥补跑一次，
//    行保持 interrupted；补跑完成前端口的 ownsInterruptedTurn 让持久化自动续跑让路。
// 桥缺席时抛错，让 startPromotedChannelRun 的 catch settle failed 并留痕。
// ============================================================================

import type { CloudRunLedger } from '../../host/services/cloudRun/cloudRunLedger';
import type { ChannelAccountStatus } from '../../shared/contract/channel';
import { isTerminalCloudRunState } from '../../shared/contract/cloudRun';
import type { CloudRunRecord } from '../../host/services/core/repositories/CloudRunRepository';
import { getChannelAgentBridge } from '../../host/channels/channelAgentBridge';
import {
  decodeChannelCloudRunPayload,
  getCloudChannelCallback,
  type ChannelCloudRunPayload,
} from '../../host/channels/channelCloudAdmission';
import { getChannelManager } from '../../host/channels/channelManager';
import { setChannelCloudRunPort } from '../../host/channels/channelCloudRunPort';
import type { WebRouteLogger } from './routeTypes';

/** 与 CloudRunRouteRuntime.settle 同语义：终态行幂等跳过，否则走合同迁移表。 */
function settleLedgerRun(ledger: CloudRunLedger, runId: string, state: 'succeeded' | 'failed'): void {
  const current = ledger.getRun(runId);
  if (!current || isTerminalCloudRunState(current.state)) return;
  ledger.transition(runId, state);
}

/** 订阅账本迁移等一条行收线；先订阅再查现值，终态在两步之间落地也不漏。resolve 值为收线终态。 */
function waitForChannelRunSettled(ledger: CloudRunLedger, runId: string): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = () => {};
    const finish = (state: string) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      resolve(state);
    };
    unsubscribe = ledger.onTransition((transition) => {
      if (transition.runId === runId && isTerminalCloudRunState(transition.toState)) finish(transition.toState);
    });
    const current = ledger.getRun(runId);
    if (current && isTerminalCloudRunState(current.state)) finish(current.state);
  });
}

/**
 * agent.ts 的 CloudRunRouteRuntime deps 增量：服务模式注入 channel 执行体，
 * 桌面态（channelCloud 未装配）为空对象——通道行为不变。注入点唯一，测试咬这里。
 */
export function channelCloudRuntimeDeps(
  channelCloud: ReturnType<typeof wireChannelCloudRun> | undefined,
): Partial<ReturnType<typeof wireChannelCloudRun>> {
  return channelCloud ?? {};
}

/**
 * 服务模式装配：注册通道→账本端口，并返回 executeChannelRun。
 * 幂等：重复调用以后一次注册为准。
 */
export function wireChannelCloudRun(input: {
  getLedger: () => CloudRunLedger;
  logger: WebRouteLogger;
}) {
  const { getLedger, logger } = input;
  // Turns a restart interrupted: each waits for its channel, then the ledger re-runs it (rows stay interrupted).
  const interrupted = new Map<string, { sessionId: string; payload: ChannelCloudRunPayload; running: boolean }>();
  let watchingReconnect = false;
  const recoverInterrupted = (readyAccountId: string) => {
    const bridge = getChannelAgentBridge();
    if (!bridge) return;
    for (const [runId, entry] of interrupted) {
      const { payload } = entry;
      if (entry.running || payload.accountId !== readyAccountId) continue;
      if (getCloudChannelCallback(payload.accountId, payload.message) === null) continue;
      entry.running = true;
      void bridge.recoverInterruptedChannelTurn(payload, runId).then((result) => {
        // A callback that vanished before the turn started leaves it for the next reconnect.
        if (result === null) entry.running = false;
        else interrupted.delete(runId);
      }, (error: unknown) => {
        interrupted.delete(runId);
        logger.error(`[CloudRun] Re-run of interrupted channel run ${runId} failed`, error);
      });
    }
  };
  setChannelCloudRunPort({
    admit: ({ sessionId, channelDeliveryId, requestJson }) =>
      getLedger().admit({ sessionId, trigger: 'channel', channelDeliveryId, requestJson }),
    settle: (runId, state) => settleLedgerRun(getLedger(), runId, state),
    deferUnstarted: (runId) => getLedger().deferUnstartedChannelRun(runId),
    waitForSettled: (runId) => waitForChannelRunSettled(getLedger(), runId),
    ownsInterruptedTurn: (sessionId) => [...interrupted.values()].some((entry) => entry.sessionId === sessionId),
  });
  return {
    onChannelReady: (listener: (accountId: string) => void) => {
      const manager = getChannelManager();
      manager.on('account_status_change', (accountId: string, status: ChannelAccountStatus) => {
        if (status === 'connected' && manager.getActiveChannel(accountId)?.status === 'connected') {
          listener(accountId);
        }
      });
    },
    canPromoteChannelRun: (record: CloudRunRecord, readyAccountId?: string): boolean => {
      // Invalid payloads and absent executors take the ordinary failure path.
      if (!getChannelAgentBridge()) return true;
      try {
        const payload = decodeChannelCloudRunPayload(record.requestJson);
        if (readyAccountId !== undefined && payload.accountId !== readyAccountId) return false;
        return getCloudChannelCallback(payload.accountId, payload.message) !== null;
      } catch {
        return true;
      }
    },
    executeChannelRun: async (record: CloudRunRecord) => {
      const bridge = getChannelAgentBridge();
      if (!bridge) {
        logger.error('[CloudRun] Promoted channel run has no ChannelAgentBridge; failing', {
          runId: record.runId,
          sessionId: record.sessionId,
        });
        throw new Error('ChannelAgentBridge is not available to execute a promoted channel run');
      }
      const payload = decodeChannelCloudRunPayload(record.requestJson);
      await bridge.runAdmittedChannelTurn(payload, record.runId);
    },
    onChannelRunInterrupted: (record: CloudRunRecord) => {
      let payload: ChannelCloudRunPayload;
      try {
        payload = decodeChannelCloudRunPayload(record.requestJson);
      } catch (error) {
        logger.error('[CloudRun] Interrupted channel run has no usable payload; not re-running', {
          runId: record.runId,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      interrupted.set(record.runId, { sessionId: record.sessionId, payload, running: false });
      logger.info('[CloudRun] Channel run interrupted by restart; re-running once its channel is back', {
        runId: record.runId,
      });
      if (!watchingReconnect) {
        watchingReconnect = true;
        const manager = getChannelManager();
        manager.on('account_status_change', (accountId: string, status: ChannelAccountStatus) => {
          if (status === 'connected' && manager.getActiveChannel(accountId)?.status === 'connected') {
            recoverInterrupted(accountId);
          }
        });
      }
      // The channel may already be back before the sweep reached this row.
      recoverInterrupted(payload.accountId);
    },
  };
}
