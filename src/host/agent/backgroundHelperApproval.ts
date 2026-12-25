import type { PermissionRequest } from '../../shared/contract';
import { getSpawnGuard } from './spawnGuard';
import { isLiveWorkflowChild } from './workflowToolApprovals';

/**
 * 这张卡是不是「后台还在干活的助手」发起的：只认宿主自己的登记（SpawnGuard 的后台标记、正在跑的
 * 工作流子代理表）。请求上有 runId / agentId 不算数——主对话工具执行中途的二次确认会带上本轮的
 * runId（shadowAdapter），主对话正等着的前台子代理也带 agentId，它们都随新消息过期。
 */
export function isBackgroundHelperApproval({ sessionId, agentId }: Pick<PermissionRequest, 'sessionId' | 'agentId'>): boolean {
  if (!agentId) return false;
  return getSpawnGuard().isDetachedWork(agentId) || isLiveWorkflowChild(sessionId, agentId);
}
