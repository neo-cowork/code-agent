import path from 'node:path';
import type { ToolCall } from '../../shared/contract/tool';
import { parseShellCommand, type ParsedShellCommand } from '../security/commandParse';
import { isBashToolName } from '../tools/toolNames';
import { AntiPatternDetector } from './antiPattern/detector';
import { READ_ONLY_TOOLS } from './loopTypes';

type Segment = ParsedShellCommand['segments'][number];

export interface TextCall {
  toolName: string;
  segment?: Segment;
  literalCommand?: string;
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

function requestedShellSteps(toolName: string, args: string): TextCall[] {
  const step = { toolName, needsExecution: true };
  const command = stringArgument(args, 'command');
  if (!command) return [step];
  // The shell parser exposes heredoc body lines as segments. Remove only
  // a terminal, unredirected verification heredoc from an incomplete call.
  const incomplete = !/\}\s*\)\s*$/.test(args);
  const source = incomplete
    ? command.replace(/&&\s*cat\s*<<\s*(\w+)\s*\n[\s\S]*?\n\1\s*$/, '')
    : command;
  if (source.includes('<<')) return [{ ...step, literalCommand: source }];
  const { segments } = parseShellCommand(source);
  if (!segments.length) return [step];
  const last = segments.at(-1);
  // A cut-off verification after a copy (e.g. && ls -l /) is not another
  // requested mutation. Never discard a later copy or a redirected write.
  if (last && incomplete && segments.at(-2)?.words[0] === 'cp'
    && ['ls', 'cat'].includes(last.words[0]) && !last.redirects.length) {
    segments.pop();
  }
  return segments.map(segment => ({ ...step, segment }));
}

export function findTextToolCalls(content: string, toolNames: readonly string[]): TextCall[] {
  const whole = new AntiPatternDetector().detectFailedToolCallPattern(content, 'explicit-calls');
  const headers = [...content.matchAll(/^[ \t]*Call(?:ing|ed)[ \t]+([^\s(]+)[ \t]*\(/gim)];
  const calls: TextCall[] = [];
  for (const [index, match] of headers.entries()) {
    const toolName = match[1];
    if (!toolNames.includes(toolName)) continue;
    const args = content.slice(match.index + match[0].length, headers[index + 1]?.index);
    if (isBashToolName(toolName)) {
      for (const step of requestedShellSteps(toolName, args)) calls.push(step);
    } else {
      calls.push({
        toolName,
        filePath: stringArgument(args, 'file_path') ?? stringArgument(args, 'path'),
        // Preserve the established recovery of complete read-only calls with findings.
        needsExecution: !whole || !READ_ONLY_TOOLS.includes(toolName),
      });
    }
  }
  if (!calls.length && whole) calls.push({ toolName: whole.toolName, needsExecution: false });
  return calls;
}

function sameSegment(expected: Segment, actual: Segment, cwd: string): boolean {
  return expected.words.length > 0 && expected.words.length === actual.words.length
    && JSON.stringify(expected.redirects) === JSON.stringify(actual.redirects)
    && JSON.stringify(expected.reads) === JSON.stringify(actual.reads)
    && expected.words.every((word, index) =>
      word === actual.words[index] || (index > 0 && path.resolve(cwd, word) === path.resolve(cwd, actual.words[index])));
}

// Parse each real execution once, even when multiple steps are awaiting evidence.
export function textToolCallMatcher(call: ToolCall, cwd: string): (pending: TextCall) => boolean {
  const actual = call.arguments.command;
  const shell = isBashToolName(call.name);
  const segments: Segment[] = [];
  if (shell && typeof actual === 'string' && !actual.includes('<<')) {
    for (const segment of parseShellCommand(actual).segments) {
      segments.push(segment);
      // A successful command can skip the right side of ||.
      if (segment.terminator === '||') break;
    }
  }
  return (pending) => {
    if (pending.toolName !== call.name) return false;
    if (shell) {
      if (pending.literalCommand) return pending.literalCommand === actual;
      const expected = pending.segment;
      return !!expected && segments.some(segment => sameSegment(expected, segment, cwd));
    }
    if (!pending.filePath) return !['Write', 'Edit'].includes(call.name);
    const target = call.arguments.file_path ?? call.arguments.path;
    return typeof target === 'string' && path.resolve(cwd, target) === path.resolve(cwd, pending.filePath);
  };
}
