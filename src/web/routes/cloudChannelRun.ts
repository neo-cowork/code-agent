// ============================================================================
// CloudChannelRun — 通道入站 ↔ 云端 run 账本的生产装配（ADR-087 S4B）
// ============================================================================
// 只在 web 服务模式（agent.ts 以 isWebServiceMode() 把关）调用 wireChannelCloudRun：
// 1) 往 host/channels 注册 ChannelCloudRunPort（admit 走 ledger.admit(trigger
//    channel)，settle 走 runtime.settle，waitForSettled 订阅账本迁移）；
// 2) 返回 executeChannelRun 交给 CloudRunRouteRuntime——提升起的 channel 行
//    从 request_json 还原载荷后经桥的 runAdmittedChannelTurn 执行。
// 3) 启动扫描打断的 channel 行（onChannelRunInterrupted）：扫描时通道还没连上的，
//    等它重连后经 ledger.admit 用原投递键重新准入，与平台重推是同一次认领，先认领者
//    执行；行重新收线前端口的 ownsInterruptedTurn 让持久化自动续跑让路。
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

interface InterruptedChannelTurn {
  accountId: string;
  sessionId: string;
  channelDeliveryId: string;
  requestJson: string;
  payload: ChannelCloudRunPayload;
  readmitted: boolean;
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
  // Turns a restart interrupted while their channel was down; held until the re-admitted row settles.
  const interrupted = new Map<string, InterruptedChannelTurn>();
  const readmitInterrupted = (readyAccountId: string) => {
    const bridge = getChannelAgentBridge();
    if (!bridge) return;
    for (const [runId, turn] of interrupted) {
      const { payload } = turn;
      if (turn.readmitted || payload.accountId !== readyAccountId) continue;
      if (getCloudChannelCallback(payload.accountId, payload.message) === null) continue;
      turn.readmitted = true;
      let ledger: CloudRunLedger;
      let admission: ReturnType<CloudRunLedger['admit']>;
      try {
        ledger = getLedger();
        // Admitting under any other account would add a row instead of reclaiming this one.
        if (ledger.resolveAccountId() !== turn.accountId) throw new Error('Neo account changed since the run was admitted');
        // Same key as a platform redelivery: the ledger reclaims the row once, keeping its run ID and quota rules.
        admission = ledger.admit({
          sessionId: turn.sessionId,
          trigger: 'channel',
          channelDeliveryId: turn.channelDeliveryId,
          requestJson: turn.requestJson,
        });
      } catch (error) {
        logger.warn('[CloudRun] Interrupted channel run could not be re-admitted; leaving it to redelivery', {
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        interrupted.delete(runId);
        continue;
      }
      void waitForChannelRunSettled(ledger, runId).then(() => { interrupted.delete(runId); });
      if (admission.duplicate) {
        logger.info('[CloudRun] Interrupted channel run was already re-admitted by its redelivery; not re-running', {
          runId,
          state: admission.record.state,
        });
        continue;
      }
      logger.info('[CloudRun] Re-admitted interrupted channel run after reconnect', { runId, state: admission.record.state });
      // A queued row waits for a slot; the ledger promotes it through executeChannelRun.
      if (admission.record.state !== 'running') continue;
      void bridge.recoverInterruptedChannelTurn(payload, runId).catch((error: unknown) => {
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
    ownsInterruptedTurn: (sessionId) => [...interrupted.values()].some((turn) => turn.sessionId === sessionId),
  });
  return {
    onChannelReady: (listener: (accountId: string) => void) => {
      const manager = getChannelManager();
      manager.on('account_status_change', (accountId: string, status: ChannelAccountStatus) => {
        if (status === 'connected' && manager.getActiveChannel(accountId)?.status === 'connected') {
          // Interrupted turns were admitted before anything still queued, so they go first.
          readmitInterrupted(accountId);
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
      const { channelDeliveryId, requestJson } = record;
      try {
        if (!channelDeliveryId || !requestJson) throw new Error('Channel cloud run has no delivery key or request');
        payload = decodeChannelCloudRunPayload(requestJson);
      } catch (error) {
        logger.error('[CloudRun] Interrupted channel run has no usable payload; not re-running', {
          runId: record.runId,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (getCloudChannelCallback(payload.accountId, payload.message) !== null) {
        // Connected before the sweep: a redelivery re-admits it; an acknowledged turn stays with the durable resume.
        logger.info('[CloudRun] Channel was already connected at the startup sweep; leaving the interrupted run to redelivery', {
          runId: record.runId,
        });
        return;
      }
      interrupted.set(record.runId, {
        accountId: record.accountId,
        sessionId: record.sessionId,
        channelDeliveryId,
        requestJson,
        payload,
        readmitted: false,
      });
      logger.info('[CloudRun] Channel run interrupted by restart; re-running once its channel is back', {
        runId: record.runId,
      });
    },
  };
}
