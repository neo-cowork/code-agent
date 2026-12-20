import type { ToolCall } from '../../../shared/contract';
import { isKnownSafeCommand } from '../../security/commandSafety';
import { isBashToolName } from '../../tools/toolNames';

export function isReadOnlyShellCheck(call: ToolCall): boolean {
  const command = call.arguments?.command;
  return isBashToolName(call.name) && typeof command === 'string' && isKnownSafeCommand(command);
}
