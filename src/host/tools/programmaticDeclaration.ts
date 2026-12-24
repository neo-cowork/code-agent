import { SCRIPT_RUNTIME } from '../../shared/constants/scriptRuntime';
import type { ProgrammaticDeclaration, ToolSchema } from '../protocol/tools';
import { globSchema } from './modules/file/glob.schema';
import { readSchema } from './modules/file/read.schema';

// The handlers that answer a program with pages, and the page version they speak.
// Keyed by schema object, so a tool that merely takes the name is never trusted.
export const pageAdapters: ReadonlyMap<ToolSchema, number> = new Map([
  [globSchema, 1],
  [readSchema, 1],
]);

const page = (data: string) => `Promise<{ ok: true, data: ${data}, coverage: { scopeId: string, snapshot: string, `
  + 'state: "complete" | "more" | "truncated" | "unknown", next?: string, coveredRanges: [number, number][], observed: number, expected?: number }, '
  + 'sourceRefs: string[] } | { ok: false, code: string, retryable: boolean, execution: "not_started" | "completed" | "unknown" }>';

/**
 * The synchronous program exists only inside an isolated Vitest run that opts in by
 * name. Deployment never registers, sends or executes it, whatever else is configured.
 */
export function isolatedProgramTest(): boolean {
  return process.env.NODE_ENV === 'test' && process.env.VITEST === 'true'
    && process.env.CODE_AGENT_PTC_ENABLED === 'test';
}

// Declaration only. Never enumerate this alongside executable workflow tools.
// Its executable side, when one is registered at all, is this same object: the nested
// binding and the request plan recognise a program by its identity.
export const runCodeDeclaration: ProgrammaticDeclaration = {
  name: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
  // Every registered name carries its own step phrase; the parent's approval row names the script run.
  stepLabel: { default: 'runCode' },
  children: [
    {
      schema: globSchema, version: SCRIPT_RUNTIME.PROGRAMMATIC_VERSION, scope: 'workspace', effect: 'read',
      signature: 'Glob(input: { pattern: string, path?: string, offset?: number, limit?: number, '
        + 'sort?: "path" | "name" | "mtime" | "size", respect_gitignore?: boolean, cursor?: string }): '
        + page('{ root: string, paths: string[], total: number, omits: string[], gaps: { code: string, count: number, paths: string[] }[] }'),
    },
    {
      schema: readSchema, version: SCRIPT_RUNTIME.PROGRAMMATIC_VERSION, scope: 'workspace', effect: 'read',
      signature: 'Read(input: { file_path: string, offset?: number, limit?: number, encoding?: "utf-8" | "gbk", '
        + 'cursor?: string, scan?: { literal: string, cursor?: string } }): '
        + page('{ rows: { line: number, text: string, column?: number, continues?: true }[], version: string, encoding: string, '
          + 'totalRows: number, endsWithNewline: boolean, invalidSequences?: number } | '
          + '{ kind: "matching_lines", hits: { line: number, columns: number[], occurrences: number }[], '
          + 'matchingLines: number, occurrences: number, positionsTruncated: boolean }'),
    },
  ],
  category: 'multiagent',
  touchesWorkDirectory: false,
  permissionLevel: 'execute',
  requiresPermission: true,
  requiresUserPresence: true,
  description: 'Run an async JavaScript function body with only the listed workspace tools.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', minLength: 1 },
      purpose: { type: 'string', minLength: 1 },
      timeoutMs: { type: 'integer', minimum: 1 },
    },
    required: ['code', 'purpose'],
  },
  outputSchema: { type: 'object', properties: {} },
};
