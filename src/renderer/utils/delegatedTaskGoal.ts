import type { Message } from '@shared/contract';
import { toPlainTaskGoal } from '@shared/utils/plainTaskGoal';

/**
 * 「收到的任务」标题下那一句目标：从派活那次工具调用的任务说明里收出来。
 * 任务说明是模型写给模型的（插件名、命令模板、守则），不原样上屏；找不到那次调用或收完为空时返回空串。
 */
export function delegatedTaskGoal(messages: readonly Message[], toolCallId: string | undefined): string {
  if (!toolCallId) return '';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const call = messages[index].toolCalls?.find((candidate) => candidate.id === toolCallId);
    if (call) return typeof call.arguments?.prompt === 'string' ? toPlainTaskGoal(call.arguments.prompt) : '';
  }
  return '';
}
