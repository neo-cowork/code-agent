import path from 'node:path';
import type { ToolCall } from '../../shared/contract/tool';
import { parseShellCommand } from '../security/commandParse';
import { isBashToolName } from '../tools/toolNames';
import { AntiPatternDetector } from './antiPattern/detector';
import { READ_ONLY_TOOLS } from './loopTypes';

export interface TextCall {
  toolName: string;
  command?: string[];
  needsExecution: boolean;
}

// Compare only the first command. A truncated follow-up (e.g. && ls -l /)
// is neither a command to execute nor evidence of what the helper ran.
function firstCommand(command: string): string[] | undefined {
  const parsed = parseShellCommand(command);
  return parsed.parsingFailed ? undefined : parsed.segments[0]?.words;
}

export function findTextToolCall(content: string, toolNames: readonly string[]): TextCall | undefined {
  const whole = new AntiPatternDetector().detectFailedToolCallPattern(content, 'explicit-calls');
  for (const match of content.matchAll(/^[ \t]*Call(?:ing|ed)[ \t]+([^\s(]+)[ \t]*\(/gim)) {
    const toolName = match[1];
    if (!toolNames.includes(toolName)) continue;
    const args = content.slice(match.index + match[0].length);
    const command = isBashToolName(toolName)
      ? /"command"\s*:\s*"((?:\\.|[^"\\])*)/.exec(args)?.[1]
      : undefined;
    return {
      toolName,
      command: command ? firstCommand(command.replace(/\\"/g, '"')) : undefined,
      // Preserve the established recovery of complete read-only calls with findings.
      needsExecution: !whole || !READ_ONLY_TOOLS.includes(toolName),
    };
  }
  // Preserve whole-response detection even for tools outside this surface.
  return whole ? { toolName: whole.toolName, needsExecution: false } : undefined;
}

export function matchesTextToolCall(pending: TextCall, call: ToolCall, cwd: string): boolean {
  if (pending.toolName !== call.name) return false;
  if (!pending.command) return !isBashToolName(call.name);
  const actual = typeof call.arguments.command === 'string' && firstCommand(call.arguments.command);
  if (!actual || actual.length !== pending.command.length) return false;
  return pending.command.every((word, index) =>
    word === actual[index] || (index > 0 && path.resolve(cwd, word) === path.resolve(cwd, actual[index])));
}
