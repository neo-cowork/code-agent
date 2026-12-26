import type { AgentEvent } from '../../shared/contract';
import { formatRunTerminalConclusionFailure } from '../../host/task/backgroundTaskTerminal';
import type { RunTerminalConclusion } from '../../host/task/runTerminalConclusion';

export function failedTaskProgress(conclusion: RunTerminalConclusion, turnId: string): AgentEvent {
  return {
    type: 'task_progress',
    data: {
      turnId, phase: 'failed', step: formatRunTerminalConclusionFailure(conclusion),
      ...(conclusion.desktopVerification ? { desktopVerification: conclusion.desktopVerification } : {}),
    },
  };
}
