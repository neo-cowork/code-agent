import { SESSION_COMMAND_CENTER_TOOL_NAMES } from '../../shared/constants/sessionCommandCenter';
import { MULTIAGENT_TOOL_NAMES } from '../../shared/constants/tools';
import type { AgentRunOptions } from '../research/types';
import { resolveSessionTaskResultLocale } from '../services/commandCenter/sessionTaskResultLocale';
import { auxiliaryRunSystemContext } from './backgroundRunOutcome';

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
    turnSystemContext: [
      ...(options?.turnSystemContext ?? []),
      auxiliaryRunSystemContext(resolveSessionTaskResultLocale()),
    ],
  };
}
