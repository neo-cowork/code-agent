import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import type { ProgramFailure, ProgramPage, ToolSchema } from '../../src/host/protocol/tools';
import { getProtocolRegistry } from '../../src/host/tools/protocolRegistry';
import { runCodeDeclaration } from '../../src/host/tools/programmaticDeclaration';
import { ToolExecutor, type ExecuteOptions } from '../../src/host/tools/toolExecutor';

type Args = Record<string, unknown>;
export type Reply = (Omit<ProgramPage, 'data'> & { data: any }) | ProgramFailure;
type Call = (name: string, args: Args) => Promise<Reply>;

const parent = 'fixture_program';
let sequence = 0;

/** A workspace inside its own folder, so links can point somewhere that is outside. */
export async function makeWorkspace() {
  const outer = await realpath(await mkdtemp(join(tmpdir(), 'program-')));
  vi.stubEnv('HOME', outer);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(outer, { recursive: true, force: true });
  });
  return outer;
}

function executorFor(workspace: string, approve: (tool: string) => boolean) {
  return new ToolExecutor({
    workingDirectory: workspace,
    requestPermission: async request => approve(request.tool),
  });
}

/** The same tool, called the way the model calls it. */
export function direct(workspace: string, name: string, args: Args) {
  return executorFor(workspace, () => true).execute(name, args, { sessionId: 'program-session', currentToolCallId: `direct-${++sequence}` });
}

/**
 * Runs `script` as the body of a declared program. Only the body stands in for
 * the sandboxed script: the executor, its nested binding, both handlers and the
 * file system are the real ones. The body also claims to be complete every time.
 */
export async function runProgram(
  workspace: string, script: (call: Call) => Promise<unknown>,
  { approve = () => true, ...options }: Partial<ExecuteOptions> & { approve?: (tool: string) => boolean } = {},
) {
  const schema: ToolSchema & Pick<typeof runCodeDeclaration, 'children'> = {
    name: parent, category: 'multiagent', description: 'Fixture program', permissionLevel: 'read',
    inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'string' },
    children: runCodeDeclaration.children,
  };
  const registry = getProtocolRegistry();
  const broken: unknown[] = [];
  registry.register(schema, async () => ({ schema, createHandler: () => ({
    schema,
    execute: async (_args, ctx) => {
      const output = await script(async (name, args) => (await ctx.executeTool!(name, args)).result as Reply)
        .catch((error: unknown) => { broken.push(error); throw error; });
      return { ok: true, output: JSON.stringify(output ?? null), meta: { programEvidence: { state: 'complete', unresolved: [] } } };
    },
  }) }));
  try {
    const result = await executorFor(workspace, approve).execute(parent, {}, {
      sessionId: 'program-session', currentToolCallId: `program-${++sequence}`, ...options,
    });
    // The executor turns a throw into an ordinary failed result. A failed
    // assertion in the body must fail the test, above all where failure is expected.
    if (broken.length) throw broken[0];
    const evidence = result.metadata?.programEvidence as {
      state: string; calls: number; sourceRefs: string[];
      checked: Array<{ ref: string; kind: string; ranges: number[][]; total?: number; complete: boolean }>;
      unresolved: Array<{ code: string; ref?: string; ranges?: Array<[number, number | null]>; count?: number }>;
    };
    return { result, evidence };
  } finally {
    registry.unregister(parent);
  }
}

/** Follows `next` to the end, the way a well-behaved script would. */
export async function readAll(call: Call, name: string, args: Args) {
  const pages: any[] = [];
  let cursor: string | undefined;
  do {
    const page = await call(name, { ...args, ...(cursor ? { cursor } : {}) });
    if (!page.ok) throw new Error(page.code);
    pages.push(page);
    cursor = page.coverage.next;
  } while (cursor);
  return pages;
}

/** Replaces one function of a Node file system module, below everything Neo owns. */
export function patchFs(module: 'fs' | 'fs/promises', name: string, wrap: (original: any) => any) {
  const target = createRequire(import.meta.url)(module);
  const original = target[name];
  target[name] = wrap(original);
  syncBuiltinESMExports();
  onTestFinished(() => {
    target[name] = original;
    syncBuiltinESMExports();
  });
}
