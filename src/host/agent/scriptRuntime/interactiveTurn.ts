import { parse } from 'acorn';
import { INTERACTIVE_SCRIPT as limits } from '../../../shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
import { getSandboxManager } from '../../sandbox/manager';
import { isolatedProgramTest, runCodeDeclaration } from '../../tools/programmaticDeclaration';
import type { ProgramRunOutcome } from '../../protocol/tools';

interface Program {
  code: string;
  parentId: string;
  depth: number;
  signal: AbortSignal;
  deadlineAt: number;
  timeoutMs?: number;
  remainingOutputBytes?: number;
  allowOversizeOutput?: boolean;
  names: readonly string[];
  // A host-owned page adapter, never selected or configured by the program.
  read: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
}

function validBody(code: string) {
  try {
    const tree = parse(code, {
      ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
    });
    const nodes: unknown[] = [tree];
    while (nodes.length) {
      const node = nodes.pop();
      if (!node || typeof node !== 'object') continue;
      if ('type' in node && node.type === 'ImportExpression') return false;
      nodes.push(...Object.values(node as Record<string, unknown>));
    }
    return true;
  } catch {
    return false;
  }
}

type Shape = (value: unknown) => boolean;
const text: Shape = value => typeof value === 'string' && value.length > 0;
const count = (min: number): Shape => value => typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
const oneOf = (...words: string[]): Shape => value => words.some(word => word === value);
const flag: Shape = value => typeof value === 'boolean';
const record = (fields: Record<string, Shape>): Shape => value => typeof value === 'object' && value !== null
  && !Array.isArray(value) && Object.entries(value).every(([key, field]) => fields[key]?.(field) === true);

// What a program may hand each of its children, argument by argument, as the declared
// signatures name them (programmaticDeclaration). Nothing else crosses the boundary.
// The executor and the handler then check the same arguments again.
const childArguments: Record<string, { required: string; fields: Record<string, Shape> }> = {
  Read: {
    required: 'file_path',
    fields: {
      file_path: text, offset: count(1), limit: count(1), encoding: oneOf('utf-8', 'gbk'), cursor: text,
      scan: record({ literal: text, cursor: text }),
    },
  },
  Glob: {
    required: 'pattern',
    fields: {
      pattern: text, path: text, offset: count(0), limit: count(1), cursor: text,
      sort: oneOf('path', 'name', 'mtime', 'size'), respect_gitignore: flag,
    },
  },
};

function checkInput(name: string, input: unknown): asserts input is Record<string, unknown> {
  const declared = childArguments[name];
  if (!declared || !input || typeof input !== 'object' || Array.isArray(input)) throw Error('INVALID_ARGS');
  const args = input as Record<string, unknown>;
  if (!declared.fields[declared.required]?.(args[declared.required])) throw Error('INVALID_ARGS');
  for (const [key, value] of Object.entries(args)) {
    if (!declared.fields[key]?.(value)) throw Error('INVALID_ARGS');
  }
}

// One host-owned, serial budget per turn. No registration, journal, replay
// or background handle. The shadow plan only consumes the platform check.
export class InteractiveTurn {
  private calls = 0;
  private bytes = 0;
  private failures = 0;
  private running = false;

  static supported() {
    try {
      return (process.platform === 'darwin' || process.platform === 'linux')
        && process.allowedNodeEnvironmentFlags.has('--permission')
        && getSandboxManager().getStatus().available;
    } catch {
      return false;
    }
  }

  async run(program: Program): Promise<ProgramRunOutcome> {
    const input = { ...program };
    if (!isolatedProgramTest() || !InteractiveTurn.supported()) return { ok: false, error: 'UNAVAILABLE' };
    if (this.running || input.depth !== 0 || !input.parentId || input.signal.aborted
        || !Number.isSafeInteger(input.deadlineAt) || input.deadlineAt <= Date.now()) {
      return { ok: false, error: 'STOPPED' } as const;
    }
    if (this.calls >= limits.turnCalls || this.bytes >= limits.turnBytes || this.failures >= limits.turnFailures) {
      return { ok: false, error: 'TURN_LIMIT' } as const;
    }
    const names = runCodeDeclaration.children.filter(child =>
      child.effect === 'read' && child.scope === 'workspace' && child.version === SCRIPT_RUNTIME.PROGRAMMATIC_VERSION
      && child.schema.permissionLevel === 'read' && input.names.includes(child.schema.name),
    ).map(child => child.schema.name);
    const activeMs = Math.min(input.timeoutMs ?? limits.activeMs, limits.activeMs);
    const output = Math.min(input.remainingOutputBytes ?? limits.outputBytes, limits.outputBytes);
    const minOutput = input.allowOversizeOutput ? 0 : 1;
    if (!names.length || !Number.isSafeInteger(activeMs) || activeMs <= 0
        || !Number.isSafeInteger(output) || output < minOutput || typeof input.code !== 'string'
        || Buffer.byteLength(input.code) > limits.sourceBytes || !input.code.trim() || !validBody(input.code)) {
      this.failures++;
      return { ok: false, error: 'INVALID_PROGRAM' } as const;
    }
    this.running = true;
    try {
      const { executeProgram } = await import('./interactiveProcess');
      const outcome = await executeProgram({
        ...input, names, activeMs, output,
        allowOversizeOutput: input.allowOversizeOutput === true,
        charge: bytes => (this.bytes += bytes) <= limits.turnBytes,
        invoke: async (name, args, signal) => {
          if (!names.includes(name)) throw Error('DENIED');
          checkInput(name, args);
          if (this.calls >= limits.turnCalls) throw Error('TURN_LIMIT');
          this.calls++;
          return input.read(name, args, signal);
        },
      });
      if (!outcome.ok) this.failures++;
      return outcome;
    } finally {
      this.running = false;
    }
  }
}
