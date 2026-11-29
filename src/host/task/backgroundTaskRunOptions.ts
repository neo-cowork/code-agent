import { SESSION_COMMAND_CENTER_TOOL_NAMES } from '../../shared/constants/sessionCommandCenter';
import { MULTIAGENT_TOOL_NAMES } from '../../shared/constants/tools';
import type { AgentRunOptions } from '../research/types';

const AUXILIARY_RUN_SYSTEM_CONTEXT = [
  '你已经在一个独立后台任务槽里，必须亲自执行这件任务。',
  '禁止调用、搜索或建议 Task、TaskManager、spawn_agent、AgentSpawn、delegate_task、steer_task、cancel_task、task_status 等任务拆分或指挥台工具；上层已经完成任务拆分。',
  'AskUserQuestion 是已经加载的核心工具。用户要求它时，第一步直接调用；不得先用 ToolSearch 查它或任何任务拆分工具，也不要把工具名或 JSON 当文字输出。',
].join('\n');

export function backgroundTaskRunOptions(
  options: AgentRunOptions | undefined,
  delegatedContext: AgentRunOptions['delegatedUserRuleContext'],
  runId?: string,
): AgentRunOptions {
  return {
    ...options,
    mode: options?.mode ?? 'normal',
    runRegistration: 'auxiliary',
    historyVisibility: 'meta',
    delegatedUserRuleContext: delegatedContext,
    ...(runId ? { runId } : {}),
    disableAutoAgent: true,
    deniedToolNames: Array.from(new Set([
      ...(options?.deniedToolNames ?? []),
      ...MULTIAGENT_TOOL_NAMES,
      ...SESSION_COMMAND_CENTER_TOOL_NAMES,
    ])),
    turnSystemContext: [...(options?.turnSystemContext ?? []), AUXILIARY_RUN_SYSTEM_CONTEXT],
  };
}
