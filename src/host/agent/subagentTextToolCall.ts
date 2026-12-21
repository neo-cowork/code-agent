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
  bareHeader?: boolean;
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
  const raw = args.trim();
  // Only a header cut off before the command value can recover by name.
  // A nonempty but undecodable action must stay pending.
  const payload = raw.replace(/\)$/, '').trim();
  const prefix = /^\{\s*["']?(\w*)$/.exec(payload);
  if (!payload || (prefix && 'command'.startsWith(prefix[1]))) {
    return [{ ...step, bareHeader: true }];
  }
  // Accept a simple single-quoted command without rewriting shell quotes
  // or evaluating model text. Ambiguous escaping is left unresolved.
  const command = raw.startsWith('{')
    ? /^\{\s*(?:'command'|"command")\s*:\s*'([^'\\]+)'\s*\}$/.exec(payload)?.[1] ?? stringArgument(raw, 'command')
    : payload;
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

export function findTextToolCalls(content: string, toolNames: readonly string[], completedCalls: ReadonlySet<string>): TextCall[] {
  const whole = new AntiPatternDetector().detectFailedToolCallPattern(content, 'explicit-calls');
  const headers = [...content.matchAll(/^[ \t]*Call(?:ing|ed)[ \t]+([^\s(]+)[ \t]*\(/gim)];
  const calls: TextCall[] = [];
  for (const [index, match] of headers.entries()) {
    const toolName = match[1];
    if (!toolNames.includes(toolName)) continue;
    const body = content.slice(match.index + match[0].length, headers[index + 1]?.index);
    const firstLine = body.split(/\r?\n/, 1)[0].trimEnd();
    // A report can quote the host's exact single-line history entry. Only
    // successful calls qualify, and standalone calls retain the original guard.
    if (!whole && completedCalls.has(`${toolName}(${firstLine}`)) continue;
    const args = /\}\s*\)$/.test(firstLine) ? firstLine : body;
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
export function textToolCallMatcher(call: ToolCall, cwd: string): (pending: TextCall) => boolean | 'unverified' {
  const actual = call.arguments.command;
  const shell = isBashToolName(call.name);
  const segments: Segment[] = [];
  let proven = false;
  if (shell && typeof actual === 'string' && !actual.includes('<<')) {
    const parsed = parseShellCommand(actual);
    // A trailing '; wc ...' can mask a skipped conditional copy. Accept
    // plain sequential lines or an AND chain, never a mixture of both.
    const andChain = parsed.segments.every(s => s.terminator === null || s.terminator === '&&');
    const sequential = parsed.segments.every(s => s.terminator === null ||
      ((s.terminator === ';' || s.terminator === '\n') && s.words[0] !== 'cp'));
    proven = !parsed.parsingFailed && !parsed.trailingOperator && (andChain || sequential)
      && !parsed.segments.some(s => ['exit', 'exec', 'return'].includes(s.words[0]));
    for (const segment of parsed.segments) {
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
      if (!expected) return pending.bareHeader === true;
      if (!segments.some(segment => sameSegment(expected, segment, cwd))) return false;
      return proven || 'unverified';
    }
    if (!pending.filePath) return true;
    const target = call.arguments.file_path ?? call.arguments.path;
    return typeof target === 'string' && path.resolve(cwd, target) === path.resolve(cwd, pending.filePath);
  };
}
