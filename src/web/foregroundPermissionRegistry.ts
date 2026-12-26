import type { PermissionDeliveryOutcome, PermissionResponse } from '../shared/contract/permission';
import type { OrchestratorPermissionIsland } from '../host/agent/orchestratorPermissions';

/**
 * `/api/run` owns its permission island per run, unlike TaskManager's desktop
 * orchestrator. Keep the active island and any older islands that still hold
 * open background-lane approvals discoverable by the HTTP response route
 * without letting an older concurrent run unregister the newer one.
 */
interface SessionPermissionIslands {
  active?: OrchestratorPermissionIsland;
  retained: Set<OrchestratorPermissionIsland>;
}

const sessionIslands = new Map<string, SessionPermissionIslands>();
const permissionStateListeners = new Set<() => void>();

export function onForegroundPermissionStateChange(listener: () => void): () => void {
  permissionStateListeners.add(listener);
  return () => { permissionStateListeners.delete(listener); };
}

function notifyPermissionStateChange(): void {
  for (const listener of [...permissionStateListeners]) listener();
}

function getOrCreateSessionIslands(sessionId: string): SessionPermissionIslands {
  let entry = sessionIslands.get(sessionId);
  if (!entry) {
    entry = { retained: new Set() };
    sessionIslands.set(sessionId, entry);
  }
  return entry;
}

function allIslandsForSession(sessionId: string): OrchestratorPermissionIsland[] {
  const entry = sessionIslands.get(sessionId);
  if (!entry) return [];
  return entry.active ? [entry.active, ...entry.retained] : [...entry.retained];
}

function pruneSettledRetained(sessionId: string): boolean {
  const entry = sessionIslands.get(sessionId);
  if (!entry) return false;
  let pruned = false;
  for (const island of [...entry.retained]) {
    if (!island.hasPendingRequests()) {
      entry.retained.delete(island);
      pruned = true;
    }
  }
  if (!entry.active && entry.retained.size === 0) {
    sessionIslands.delete(sessionId);
  }
  return pruned;
}

export function registerForegroundPermissionIsland(
  sessionId: string,
  island: OrchestratorPermissionIsland,
): void {
  // 同会话新 run 注册时，只解除上一座岛里主对话自己的过期请求（keepBackgroundHelpers），
  // 仍挂着后台助手审批的旧岛保留在 retained 里，直到它的最后一条请求结算或用户显式 Stop/改向。
  const previous = sessionIslands.get(sessionId)?.active;
  const older = previous === island ? undefined : previous;
  older?.drainPendingPermissions('deny', { keepBackgroundHelpers: true });
  // drain 会同步发收卡事件，已收线的旧岛可能借此注销自己并删掉整条记录：解除完再取记录，
  // 否则新岛会挂在一条已不在表里的记录上，这一轮的卡全都点不到。
  const entry = getOrCreateSessionIslands(sessionId);
  if (older?.hasPendingRequests()) entry.retained.add(older);
  entry.retained.delete(island);
  entry.active = island;
  pruneSettledRetained(sessionId);
}

export function unregisterForegroundPermissionIsland(
  sessionId: string,
  island: OrchestratorPermissionIsland,
): void {
  const entry = sessionIslands.get(sessionId);
  if (!entry) return;
  let removed = false;
  if (entry.active === island) {
    entry.active = undefined;
    removed = true;
  }
  if (entry.retained.delete(island)) {
    removed = true;
  }
  pruneSettledRetained(sessionId);
  if (removed) {
    notifyPermissionStateChange();
  }
}

export function supersedeForegroundInteractiveApprovals(
  sessionId: string,
  options?: { keepBackgroundHelpers?: boolean },
): void {
  for (const island of allIslandsForSession(sessionId)) {
    island.supersedeInteractivePendingApprovals(options);
  }
  if (pruneSettledRetained(sessionId)) {
    notifyPermissionStateChange();
  }
}

/**
 * 用户 Stop（/cancel）：整岛解除该会话登记的全部审批（含当前岛及所有保留的旧后台岛）并注销。
 * 调用方先发后台 abort 再调这里：审批属于发起它的 run，run 停了卡就收回，留着只会变成
 * 「后台任务卡住却没东西可点」或「点了也没用」的死卡（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1）。
 * keepRegistered：当前岛的 run 还活着（正在收尾）时只解卡不注销——注册归它自己的收线清理管，
 * 收尾期间再抛的审批仍要点得到（r1）；已清空的旧保留岛随手释放。
 */
export function drainForegroundPermissionIsland(sessionId: string, options?: { keepRegistered?: boolean }): void {
  const entry = sessionIslands.get(sessionId);
  if (!entry) return;
  const hadRetained = entry.retained.size > 0;
  for (const island of allIslandsForSession(sessionId)) {
    island.drainPendingPermissions('deny');
  }
  entry.retained.clear();
  if (!options?.keepRegistered) {
    entry.active = undefined;
  }
  pruneSettledRetained(sessionId);
  if (!options?.keepRegistered || hadRetained) {
    notifyPermissionStateChange();
  }
}

/**
 * run 收线后迟到的审批把岛挂回注册表（N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO）。
 * /api/run 收线时后台 lane 的审批可能还没抛（ask 晚于 finalize 几秒）：收线清理看到
 * 「岛上无 pending」把岛注销了，lane 随后抛的审批照常发事件，但注册表里没有这座岛
 * ——快照补全列不出它、点击应答落 unknown_request（真机实证）。
 * 注册表无当前岛时设为当前岛；新 run 已注册自己的岛时绝不覆盖 active，只要旧岛确有
 * 未决请求就挂入 retained，使其照常被列出、应答、Stop 与 redirect 覆盖。
 */
export function reregisterForegroundPermissionIsland(
  sessionId: string,
  island: OrchestratorPermissionIsland,
): void {
  const entry = getOrCreateSessionIslands(sessionId);
  if (entry.active === island || entry.retained.has(island)) return;
  if (!entry.active) {
    entry.active = island;
    notifyPermissionStateChange();
    return;
  }
  if (!island.hasPendingRequests()) return;
  entry.retained.add(island);
  notifyPermissionStateChange();
}

export function hasPendingForegroundPermission(sessionId: string): boolean {
  return allIslandsForSession(sessionId).some((island) => island.hasPendingRequests());
}

export function listForegroundPermissionRequests() {
  return [...sessionIslands.keys()]
    .flatMap((sessionId) => allIslandsForSession(sessionId))
    .flatMap((island) => island.listPendingRequests());
}

export function deliverForegroundPermissionResponse(
  sessionId: string,
  requestId: string,
  response: PermissionResponse,
  updatedArgs?: Record<string, unknown>,
): PermissionDeliveryOutcome | undefined {
  // 同一会话可能同时有当前前台岛、旧后台保留岛和后台任务（delegate_task）在等审批：只有这个
  // requestId 确实登记在某座岛上才由它应答，否则返回 undefined 让调用方继续
  // 投给 TaskManager——否则前台岛的 unknown_request 会把后台审批的点击整个吞掉。
  const owner = allIslandsForSession(sessionId)
    .find((island) => island.listPendingRequests().some((request) => request.id === requestId));
  if (!owner) return undefined;
  const outcome = owner.handlePermissionResponse(requestId, response, updatedArgs);
  const pruned = pruneSettledRetained(sessionId);
  if ((outcome !== 'unknown_request' && outcome !== 'storage_unavailable') || pruned) {
    notifyPermissionStateChange();
  }
  return outcome;
}
