// ============================================================================
// 审批响应投递（web 路径）——从 webServer.ts 原地抽出（该文件已到 god-file 上限）
// ============================================================================
//
// 2026-07-26 真机：点「允许」点不动，打接口稳定返回 `{"error":"Agent not initialized"}`
// 且**全链路零日志**。真因不是 TaskManager 拿错实例，而是这里原本把请求转发给
// `agent.ipc.ts` 的 legacy handler，而 webServer 传给它的 `getAppService: () => null`
// （webServer.ts 里明写着 "Web mode uses HTTP API, not AppService"）——
// **发行版跑的就是 web 路径，所以这条投递链在生产上从来没通过**。
// 同族前科见 webServer.ts 步骤 5~9 的 web/main 路径分离修复。
//
// 修法：不再经过 AppService，直接投给 TaskManager 单例（web 路径在 createAgentRuntime
// 里已经初始化过它），并且每一个出口都指名道姓留痕 + 回报 outcome，绝不静默 200。

import { CLOUD_CRON_APPROVAL_RETRY } from '../shared/constants/cronErrors';
import { getInboundPairingService } from '../host/channels/inboundPairingService';
import { respondToCloudCronApproval } from '../host/cron/cronApprovalBridge';
import { IPC_CHANNELS } from '../shared/ipc';
import { getTaskManager } from '../host/task/TaskManager';
import { closeDeadParkedApproval } from '../host/agent/parkedApprovalHydration';
import { resumeSurvivingParkedApproval } from '../host/agent/parkedApprovalResume';
import { getSwarmLaunchApprovalGate } from '../host/agent/swarmLaunchApproval';
import { isApprovePermissionResponse } from '../shared/contract/permission';
import { deliverForegroundPermissionResponse } from './foregroundPermissionRegistry';
import { deliveredAnswerKind, resolvedBroadcastFor, type CrossWindowDeliveredSource } from './crossWindowAnswerSync';
import { broadcastSSE } from './helpers/sse';
import type { PermissionDeliveryOutcome, PermissionResponse } from '../shared/contract/permission';
import type { PermissionRequest } from '../shared/contract';
import type { PendingDevPermissionRequest } from './routes/dev';
import type { WebRouteLogger } from './routes/routeTypes';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown | Promise<unknown>;

interface PermissionResponseDeps {
  handlers: Map<string, IpcHandler>;
  pendingDevPermissions: Map<string, PendingDevPermissionRequest>;
  getCurrentSessionId: () => string | null;
  /** 宿主当前仍可应答的审批；答完后据此给其他窗口补发 resolved。不传则不广播。 */
  listPendingPermissionRequests?: () => PermissionRequest[];
  logger: Pick<WebRouteLogger, 'info' | 'warn'>;
}

/** outcome → HTTP 错误码。delivered 不在此表内。 */
const FAILURE_CODES: Record<Exclude<PermissionDeliveryOutcome, 'delivered'>, string> = {
  unknown_request: 'PENDING_PERMISSION_NOT_FOUND',
  no_orchestrator: 'NO_ACTIVE_ORCHESTRATOR',
  no_session: 'NO_ACTIVE_SESSION',
  storage_unavailable: 'PENDING_APPROVAL_STORAGE_UNAVAILABLE',
};

export function installPermissionResponseHandler(deps: PermissionResponseDeps) {
  const { handlers, pendingDevPermissions, getCurrentSessionId, listPendingPermissionRequests, logger } = deps;

  type DeliveredAnswerData = {
    requestId: string;
    sessionId?: string | null;
    source?: CrossWindowDeliveredSource;
    decision?: 'approved' | 'rejected';
    outcome?: PermissionDeliveryOutcome;
    resumed?: string;
    closed?: true;
  };
  type DeliverInnerResult =
    | { success: true; data: DeliveredAnswerData }
    | { success: false; error: { code: string; message: string } };

  const deliverInner = async (_event: unknown, ...args: unknown[]): Promise<DeliverInnerResult> => {
      const [requestId, response, sessionId] = args as [string, PermissionResponse, string | undefined];
      const pending = pendingDevPermissions.get(requestId);
      if (pending) {
        logger.info('Permission response delivered (web-dev pending)', { requestId, response });
        pending.resolve(response);
        return {
          success: true,
          data: {
            requestId,
            sessionId: sessionId || pending.request.sessionId,
            source: 'web-dev-real-approval',
          },
        };
      }

      // 第 4 个参数是审批卡「改一改再确认」带回来的 updatedArgs（PermissionCard 只在
      // 'allow' 时追加）。这条链曾静默丢掉它：卡上改过的内容进不了工具调用（FB-2606）。
      // 非 plain object 一律拒收且不动挂起请求——它仍可被正常裁决。
      const rawUpdatedArgs = args[3];
      if (rawUpdatedArgs !== undefined && rawUpdatedArgs !== null
          && (typeof rawUpdatedArgs !== 'object' || Array.isArray(rawUpdatedArgs))) {
        logger.warn('Permission response rejected: updatedArgs is not a plain object', {
          requestId,
          response,
          sessionId,
        });
        return {
          success: false,
          error: {
            code: 'INVALID_UPDATED_ARGS',
            message: `Permission response for ${requestId} carried an invalid updatedArgs payload`,
          },
        };
      }
      const updatedArgs = (rawUpdatedArgs ?? undefined) as Record<string, unknown> | undefined;

      const cloudOutcome = await respondToCloudCronApproval(requestId, sessionId, response, 'local-ui', updatedArgs);
      if (cloudOutcome) {
        return cloudOutcome === 'delivered'
          ? { success: true, data: { requestId, sessionId, source: 'cloud-cron' } }
          : { success: false, error: { code: cloudOutcome === 'retryable' ? CLOUD_CRON_APPROVAL_RETRY : FAILURE_CODES.unknown_request, message: 'Cloud schedule approval could not be delivered.' } };
      }

      if (getInboundPairingService().resolve(requestId, response)) {
        logger.info('Permission response delivered (web channel pairing)', { requestId, response, sessionId });
        return { success: true, data: { requestId, sessionId, source: 'channel-pairing' } };
      }

      const targetSessionId = sessionId || getCurrentSessionId();

      // 团队启动审批（kind='launch'）不在权限岛 / TaskManager 的挂起表里，只活在启动闸门：
      // 收件箱、运行记录状态条回传的应答必须先在这里认领，否则一路落到 unknown_request
      // 被丢弃（11-27 夜跑 F15：同一 id 被丢 111 次，定时任务永远「运行中」）。
      const launchGate = getSwarmLaunchApprovalGate();
      const launchRequest = launchGate.getPendingRequests().find((request) => request.id === requestId);
      if (launchRequest) {
        if (launchRequest.sessionId !== targetSessionId) {
          logger.warn('Team launch approval response not delivered: session mismatch (web)', {
            requestId,
            response,
            sessionId: targetSessionId,
            ownerSessionId: launchRequest.sessionId,
          });
          return {
            success: false,
            error: {
              code: 'LAUNCH_APPROVAL_SESSION_MISMATCH',
              message: `Team launch approval ${requestId} belongs to another session (session=${targetSessionId ?? 'none'})`,
            },
          };
        }
        if (updatedArgs) {
          logger.warn('Team launch approval response rejected: a launch cannot be edited (web)', {
            requestId,
            response,
            sessionId: targetSessionId,
          });
          return {
            success: false,
            error: {
              code: 'LAUNCH_APPROVAL_NOT_EDITABLE',
              message: `Team launch approval ${requestId} does not accept edited arguments`,
            },
          };
        }
        if (!launchGate.hasLiveWaiter(requestId)) {
          // 重启后载回的行：没有人在等这个答案，改了状态也启动不了任何成员。原样留着，
          // 等 run 恢复后用同一 id 重新发起；绝不回一个什么都没发生的 success。
          logger.warn('Team launch approval response not delivered: no run is waiting on it (web)', {
            requestId,
            response,
            sessionId: targetSessionId,
          });
          return {
            success: false,
            error: {
              code: 'LAUNCH_APPROVAL_NO_WAITER',
              message: `Team launch approval ${requestId} has no run waiting on it (session=${targetSessionId})`,
            },
          };
        }
        const approved = isApprovePermissionResponse(response);
        const scope = { sessionId: launchRequest.sessionId, runId: launchRequest.runId };
        const settled = approved
          ? launchGate.approve(requestId, undefined, scope)
          : launchGate.reject(requestId, 'Rejected by the user in the review inbox. Do not retry this team launch.', scope);
        if (!settled) {
          // 并发：别处（会话卡 / 到期计时器）先一步结算了。
          logger.warn('Team launch approval response not delivered: already settled (web)', {
            requestId,
            response,
            sessionId: targetSessionId,
          });
          return {
            success: false,
            error: {
              code: FAILURE_CODES.unknown_request,
              message: `Team launch approval ${requestId} was already settled (session=${targetSessionId})`,
            },
          };
        }
        logger.info('Team launch approval response delivered (web)', {
          requestId,
          response,
          sessionId: targetSessionId,
          decision: approved ? 'approved' : 'rejected',
        });
        return {
          success: true,
          data: {
            requestId,
            sessionId: targetSessionId,
            source: 'team-launch-approval',
            decision: approved ? 'approved' : 'rejected',
          },
        };
      }

      const foregroundOutcome = targetSessionId
        ? deliverForegroundPermissionResponse(targetSessionId, requestId, response, updatedArgs)
        : undefined;
      if (foregroundOutcome !== undefined) {
        if (foregroundOutcome === 'delivered') {
          logger.info('Permission response delivered (web foreground)', { requestId, response, sessionId: targetSessionId, edited: Boolean(updatedArgs) });
          return { success: true, data: { requestId, sessionId: targetSessionId, source: 'foreground-permission-island' } };
        }
        logger.warn('Permission response not delivered (web foreground)', {
          requestId,
          response,
          sessionId: targetSessionId,
          outcome: foregroundOutcome,
        });
        return {
          success: false,
          error: {
            code: FAILURE_CODES[foregroundOutcome],
            message: `Permission response for ${requestId} not delivered (${foregroundOutcome}, session=${targetSessionId})`,
          },
        };
      }

      let deliverySessionId = targetSessionId;
      if (!deliverySessionId) {
        const ownerSessionId = getTaskManager().listPendingPermissionRequests()
          .find((request) => request.id === requestId)?.sessionId;
        if (ownerSessionId) {
          deliverySessionId = ownerSessionId;
          logger.info('Permission response without session routed by requestId owner (web)', {
            requestId,
            sessionId: ownerSessionId,
          });
        }
      }

      const outcome: PermissionDeliveryOutcome = deliverySessionId
        ? getTaskManager().handlePermissionResponse(deliverySessionId, requestId, response, updatedArgs)
        : 'no_session';

      if (outcome === 'delivered') {
        logger.info('Permission response delivered (web)', { requestId, response, sessionId: deliverySessionId, edited: Boolean(updatedArgs) });
        return { success: true, data: { requestId, sessionId: deliverySessionId, source: 'task-manager' } };
      }

      // 台账这一次写不进去 ≠ 宿主已死：内存 promise 还在、run 还活着，收口会把用户的
      // 「允许」翻成永久 rejected 且附一句假理由，此后再点也裁决不了。原样留着等重试。
      if (outcome === 'storage_unavailable') {
        logger.warn('Permission response not delivered, approval left decidable (web)', {
          requestId,
          response,
          sessionId: deliverySessionId,
          outcome,
        });
        return {
          success: false,
          error: {
            code: FAILURE_CODES[outcome],
            message: `Permission response for ${requestId} could not be recorded (${outcome}, session=${deliverySessionId ?? 'none'}); retry`,
          },
        };
      }

      // 停车审批的宿主已随进程重启消失：幸存行接手给台账单发执行器（批准执行一次 /
      // 拒绝落 denied 结果），其余照旧 fail-closed 拒绝并从待办收口。
      // 带着改过的参数来的应答绝不能走恢复：恢复路径重放的是台账里的原始 args，
      // 用户的编辑会无声丢回原始内容（fail-open）。停车审批没有编辑口，fall through
      // 到死行收口 / 未送达失败。
      const resumed = updatedArgs
        ? { handled: false as const }
        : await resumeSurvivingParkedApproval({ requestId, response });
      if (resumed.handled && resumed.status === 'retry') {
        return { success: false, error: { code: FAILURE_CODES.storage_unavailable, message: 'WAKE_OWNER_RETRY' } };
      }
      if (resumed.handled) {
        logger.info('Parked approval resumed from message ledger (web)', {
          requestId,
          response,
          sessionId: deliverySessionId,
          outcome: resumed.status,
        });
        return {
          success: true,
          data: { requestId, sessionId: deliverySessionId, outcome, resumed: resumed.status },
        };
      }
      if (closeDeadParkedApproval(requestId)) {
        logger.warn('Parked approval rejected on dead resolve (web)', { requestId, outcome });
        return {
          success: true,
          data: { requestId, sessionId: deliverySessionId, outcome, closed: true },
        };
      }
      logger.warn('Permission response not delivered (web)', {
        requestId,
        response,
        sessionId: deliverySessionId,
        outcome,
      });
      return {
        success: false,
        error: {
          code: FAILURE_CODES[outcome],
          message: `Permission response for ${requestId} not delivered (${outcome}, session=${deliverySessionId ?? 'none'})`,
        },
      };
    };
  // 用户在某个窗口答了审批：同会话的其他窗口还留着这张卡。哪些来源要补一条
  // 不带 decision 的 resolved，由 crossWindowAnswerSync 统一决定。停车行不在内存
  // pending 列表里，所以只带 request id。团队启动和提问走各自的通道，这里不重复发。
  const deliver = async (event: unknown, ...args: unknown[]) => {
    const requestId = args[0];
    const answered = typeof requestId === 'string'
      ? listPendingPermissionRequests?.().find((request) => request.id === requestId)
      : undefined;
    const result = await deliverInner(event, ...args);
    const data = result.success && result.data && typeof result.data === 'object'
      ? result.data as { source?: unknown; resumed?: unknown; closed?: unknown; sessionId?: unknown; requestId?: unknown }
      : undefined;
    const kind = deliveredAnswerKind(data);
    if (kind && data) {
      const broadcast = resolvedBroadcastFor(kind, {
        knownRequest: answered,
        sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
        requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
      });
      if (broadcast) {
        broadcastSSE(IPC_CHANNELS.PERMISSION_SYNC, broadcast);
        // 行上的「等你确认」由宿主按剩余待答重算，让每个窗口重读会话列表。
        broadcastSSE(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
      }
    }
    return result;
  };
  handlers.set(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, async (event, ...args) => deliver(event, ...args));
  return (requestId: string, response: PermissionResponse, sessionId: string) => deliver(null, requestId, response, sessionId);
}
