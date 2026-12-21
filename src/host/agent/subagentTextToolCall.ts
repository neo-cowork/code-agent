import path from 'node:path';
import type { ToolCall } from '../../shared/contract/tool';
import { parseShellCommand } from '../security/commandParse';
import { isBashToolName } from '../tools/toolNames';
import { AntiPatternDetector } from './antiPattern/detector';
import { READ_ONLY_TOOLS } from './loopTypes';

export interface TextCall {
  toolName: string;
  command?: string;
  filePath?: string;
  needsExecution: boolean;
}

// Decode a single JSON string even when the surrounding call ended mid-value.
// This is evidence for comparison only, never input to the tool executor.
function stringArgument(args: string, key: 'command' | 'file_path' | 'path'): string | undefined {
  const value = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`).exec(args)?.[1];
  if (!value) return undefined;
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return undefined;
  }
}

export function findTextToolCall(content: string, toolNames: readonly string[]): TextCall | undefined {
  const whole = new AntiPatternDetector().detectFailedToolCallPattern(content, 'explicit-calls');
  for (const match of content.matchAll(/^[ \t]*Call(?:ing|ed)[ \t]+([^\s(]+)[ \t]*\(/gim)) {
    const toolName = match[1];
    if (!toolNames.includes(toolName)) continue;
    const args = content.slice(match.index + match[0].length);
    return {
      toolName,
      command: isBashToolName(toolName) ? stringArgument(args, 'command') : undefined,
      filePath: stringArgument(args, 'file_path') ?? stringArgument(args, 'path'),
      // Preserve the established recovery of complete read-only calls with findings.
      needsExecution: !whole || !READ_ONLY_TOOLS.includes(toolName),
    };
  }
  return whole ? { toolName: whole.toolName, needsExecution: false } : undefined;
}

export function matchesTextToolCall(pending: TextCall, call: ToolCall, cwd: string): boolean {
  if (pending.toolName !== call.name) return false;
  if (!isBashToolName(call.name)) {
    if (!pending.filePath) return !['Write', 'Edit'].includes(call.name);
    const target = call.arguments.file_path ?? call.arguments.path;
    return typeof target === 'string' && path.resolve(cwd, target) === path.resolve(cwd, pending.filePath);
  }

  const actual = call.arguments.command;
  if (!pending.command || typeof actual !== 'string') return false;
  // Exact matches work even for heredocs and multiline commands. For a copy,
  // a malformed verification suffix must not invalidate the first segment.
  if (pending.command === actual) return true;
  const expected = parseShellCommand(pending.command).segments[0]?.words;
  const executed = parseShellCommand(actual).segments[0]?.words;
  if (!expected?.length || expected.length !== executed?.length) return false;
  return expected.every((word, index) =>
    word === executed[index] || (index > 0 && path.resolve(cwd, word) === path.resolve(cwd, executed[index])));
}
