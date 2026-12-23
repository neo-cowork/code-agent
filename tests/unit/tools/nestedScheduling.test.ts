import { onTestFinished, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import { ResourceLockManager } from '../../../src/host/services/infra/resourceLockManager';
import { runScriptInSandbox } from '../../../src/host/agent/scriptRuntime/sandbox';
import { executePocToolViaProtocol } from '../../../src/host/tools/dispatch/shadowAdapter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolContext, ToolSchema } from '../../../src/host/protocol/tools';
import { runCodeDeclaration } from '../../../src/host/tools/programmaticDeclaration';
import { clearApprovalWait, getApprovalWaitMs } from '../../../src/host/tools/toolExecutionTelemetry';
import { getWriteIsolationManager, getWriteIsolationScope } from '../../../src/host/security/writeIsolation';
import { createToolExecutionWatchdog } from '../../../src/host/agent/runtime/toolExecutionTimeout';
import { classifyToolCalls } from '../../../src/host/agent/toolExecution/parallelStrategy';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { SCRIPT_RUNTIME } from '../../../src/shared/constants/scriptRuntime';

const parent = 'fixture_conductor';
const reader = 'fixture_inspect';
const writer = 'fixture_exclusive';
const registry = getProtocolRegistry();
let dir: string;
let starts: string[];
let ends: string[];
let held: Map<string, () => void>;
let approvals: Map<string, () => void>;
let signals: AbortSignal[];
let denied: string[];
let submit: NonNullable<ToolContext['executeTool']>;
let delayWriterLoad: (() => Promise<void>) | undefined;
let done: () => void;
let controller: AbortController;
const wait = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true), { timeout: 3000 });

function register(name: string, execute: (label: string, ctx: ToolContext) => Promise<void>) {
  const schema: ToolSchema = {
    name, category: 'multiagent', description: name,
    inputSchema: { type: 'object', properties: { label: { type: 'string' } } },
    outputSchema: { type: 'string' }, permissionLevel: name === writer ? 'execute' : 'read',
    requiresPermission: name === reader, readOnly: name !== writer,
  };
  registry.register(schema, async () => {
    if (name === writer) await delayWriterLoad?.();
    return { schema, createHandler: () => ({
      schema, async execute(args, context) {
        await execute(String((args as Record<string, unknown>).label), context);
        return { ok: true, output: 'ok' };
      },
    }) };
  });
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'nested-scheduling-')));
  vi.stubEnv('HOME', dir);
  delayWriterLoad = undefined;
  submit = undefined!; done = undefined!;
  starts = []; ends = []; signals = []; denied = [];
  held = new Map(); approvals = new Map();
  controller = new AbortController();
  register(parent, async (_, ctx) => {
    submit = ctx.executeTool!;
    await new Promise<void>(resolve => { done = resolve; });
  });
  for (const name of [reader, writer]) register(name, async (label, ctx) => {
    starts.push(label);
    signals.push(ctx.abortSignal);
    await new Promise<void>(resolve => {
      held.set(label, resolve);
      if (label !== 'slow') ctx.abortSignal.addEventListener('abort', () => resolve(), { once: true });
    });
    ends.push(label);
  });
});
afterEach(async () => {
  controller.abort();
  clearApprovalWait('owner');
  done?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const name of [parent, reader, writer]) registry.unregister(name);
  await rm(dir, { recursive: true, force: true });
});

async function launch(park = 0) {
  let asked = 0;
  const executor = new ToolExecutor({
    workingDirectory: dir, forcePermissionHandler: true,
    requestPermission: async (request, signal) => {
      if (request.tool === reader && ++asked <= park) {
        signals.push(signal!);
        await new Promise<void>(resolve => approvals.set(String(asked), resolve));
      }
      return true;
    },
  });
  const run = executor.execute(parent, {}, {
    currentToolCallId: 'owner', sessionId: 'synthetic', deniedToolNames: denied, abortSignal: controller.signal,
  });
  await wait(() => typeof submit === 'function' && !!done);
  return { run, executor };
}

it('runs reads together, fences W and C, keeps other workspaces live and closes on return', async () => {
  const { run } = await launch();
  const calls = ['A', 'B', 'W', 'C'].map(label => submit(label === 'W' ? writer : reader, { label }));
  await wait(() => starts.length === 2);
  expect(starts.sort()).toEqual(['A', 'B']);
  held.get('A')!();
  await wait(() => ends.length === 1);
  expect(starts).toHaveLength(2);
  held.get('B')!();
  await wait(() => starts.includes('W'));
  expect(ends).toEqual(['A', 'B']);
  const release = await getWriteIsolationManager().acquire(getWriteIsolationScope('other', {}, dir + '-other', 'execute')!);
  release();
  expect(starts).toEqual(['A', 'B', 'W']);
  held.get('W')!();
  await wait(() => starts.includes('C'));
  expect(ends.at(-1)).toBe('W');
  held.get('C')!();
  expect((await Promise.all(calls)).map(c => c.success)).toEqual([true, true, true, true]);
  done();
  expect((await run).success).toBe(true);
  expect((await submit(reader, {})).success).toBe(false);
  const scope = (origin: ToolSchema) => getWriteIsolationScope(origin.name, {}, dir, 'execute', dir, origin);
  expect(scope(runCodeDeclaration)).toBeNull();
  expect(scope({ ...runCodeDeclaration })).toMatchObject({ kind: 'workspace' });
  const batch = classifyToolCalls([SCRIPT_RUNTIME.PROGRAMMATIC_PARENT, reader].map(name => ({ id: name, name, arguments: {} })));
  expect(batch.deferred.map(e => e.toolCall.name)).toEqual([reader]);
});

it.each(['parent', 'signal', 'deadline', 'revoked', 'cpuLimit', 'policy'] as const)(
  'withdraws approval, queue and active handler on %s', async reason => {
    const ledger = vi.spyOn(getToolLedgerSink(), 'appendToolExecutionComplete');
    const { run } = await launch(1);
    const stop = new AbortController();
    const calls = [submit(reader, { label: 'A' }, { [reason]: stop.signal }),
      submit(reader, { label: 'B' }), submit(writer, { label: 'W' }), submit(reader, { label: 'C' })];
    await wait(() => approvals.size === 1 && starts.length === 1);
    if (reason === 'parent') controller.abort();
    else if (reason === 'policy') denied.push(reader);
    else stop.abort();
    expect((await Promise.all(calls)).every(c => !c.success)).toBe(true);
    approvals.get('1')!();
    stop.abort();
    expect(signals.every(s => s.aborted)).toBe(true);
    expect(ends).toEqual(starts);
    expect(starts).toHaveLength(1);
    expect((await submit(reader, {})).success).toBe(false);
    done();
    done();
    expect((await run).success).toBe(false);
    const records = ledger.mock.calls.map(([record]) => record);
    expect(records.filter(r => r.toolName === parent).map(r => r.status)).toEqual(['error']);
    expect(records.filter(r => r.toolName === reader).map(r => r.status)).toEqual(['error']);
  });

it('withdraws a blocked lock and aborts abandoned work on parent death', async () => {
  const ledger = vi.spyOn(getToolLedgerSink(), 'appendToolExecutionComplete');
  const { run } = await launch();
  const manager = getWriteIsolationManager();
  const scope = getWriteIsolationScope(writer, {}, dir, 'execute')!;
  const release = await manager.acquire(scope);
  const acquire = vi.spyOn(manager, 'acquire');
  const blocked = submit(writer, { label: 'W' });
  await wait(() => acquire.mock.calls.length > 0);
  done();
  expect((await run).success).toBe(false);
  expect((await blocked).success).toBe(false);
  release();
  (await manager.acquire(scope))();
  expect(starts).toEqual([]);
  expect(ledger.mock.calls.filter(([r]) => r.toolName === parent)).toHaveLength(1);
});

it('charges overlapping approval once and keeps a 130s approval alive', async () => {
  const { run } = await launch(2);
  vi.useFakeTimers();
  const watch = createToolExecutionWatchdog({ toolName: parent, toolCallId: 'owner', startedAt: Date.now(),
    onEvent: vi.fn(), onTimeoutWarn: vi.fn() });
  const abort = vi.fn();
  const outcome = watch.awaitExecution(run, abort);
  const first = submit(reader, { label: 'A' });
  await wait(() => approvals.size === 1);
  const start = Date.now() - getApprovalWaitMs('owner', Date.now());
  await vi.advanceTimersByTimeAsync(10_000);
  const second = submit(reader, { label: 'B' });
  await wait(() => approvals.size === 2);
  await vi.advanceTimersByTimeAsync(120_000);
  approvals.get('1')!();
  await wait(() => held.has('A'));
  held.get('A')!();
  expect((await first).success).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getApprovalWaitMs('owner', Date.now())).toBeGreaterThanOrEqual(140_000);
  expect(getApprovalWaitMs('owner', Date.now())).toBe(Date.now() - start);
  approvals.get('2')!();
  await wait(() => held.has('B'));
  held.get('B')!();
  expect((await second).success).toBe(true);
  done();
  expect((await outcome).success).toBe(true);
  expect(abort).not.toHaveBeenCalled();
  watch.stop();
});

it('does not lend approval time to an executing sibling', async () => {
  const { run } = await launch(1);
  vi.useFakeTimers();
  const calls = [submit(reader, { label: 'A' }), submit(reader, { label: 'B' })];
  await wait(() => signals.length === 2);
  await vi.advanceTimersByTimeAsync(130_000);
  expect(signals.every(s => s.aborted)).toBe(true);
  expect((await Promise.all(calls)).every(c => !c.success)).toBe(true);
  done();
  await run;
});

it('denies expired approval even if the provider later accepts', async () => {
  const { run } = await launch(1);
  vi.useFakeTimers();
  const restore = INTERACTION_TIMEOUTS.PARKED_APPROVAL;
  Object.assign(INTERACTION_TIMEOUTS, { PARKED_APPROVAL: 150_000 });
  onTestFinished(() => { Object.assign(INTERACTION_TIMEOUTS, { PARKED_APPROVAL: restore }); });
  const call = submit(reader, { label: 'A' });
  await wait(() => approvals.size === 1);
  await vi.advanceTimersByTimeAsync(151_000);
  expect((await call).success).toBe(false);
  approvals.get('1')!();
  done();
  await run;
  expect(starts).toEqual([]);
});

it('cancels only the matching mutation lock ticket for a shared actor', async () => {
  const locks = new ResourceLockManager();
  try {
    const stop = new AbortController();
    const target = join(dir, 'item');
    await locks.acquire('other', target);
    const first = locks.acquire('same', target, 'exclusive', { wait: true });
    const second = locks.acquire('same', target, 'exclusive', { wait: true, signal: stop.signal });
    expect(locks.getStatus().waitingRequests).toBe(2);
    stop.abort();
    expect((await second).acquired).toBe(false);
    locks.release('other', target);
    expect((await first).acquired).toBe(true);
    locks.release('same', target);
    expect(locks.getStatus()).toMatchObject({ waitingRequests: 0, totalLocks: 0 });
  } finally {
    locks.dispose();
  }
});

it('keeps CPU enforcement live during approval and settles once on process exit', async () => {
  const { run } = await launch(1);
  const ledger = vi.spyOn(getToolLedgerSink(), 'appendToolExecutionComplete');
  const cpu = new AbortController();
  const waiting = submit(reader, { label: 'A' }, { cpuLimit: cpu.signal });
  await wait(() => approvals.size === 1);
  const timeout = vi.fn(() => cpu.abort());
  const outcome = await runScriptInSandbox({
    script: 'while (true) {}', signal: controller.signal, useOsSandbox: false,
    timeoutMs: 10_000, cpuTimeLimitMs: 100, cpuPollIntervalMs: 25, onCpuTimeout: timeout,
    onRpc: async req => ({ id: req.id, ok: false, error: 'unexpected' }),
  });
  expect(outcome.ok).toBe(false);
  expect(timeout).toHaveBeenCalledTimes(1);
  expect((await waiting).success).toBe(false);
  approvals.get('1')!();
  done();
  done();
  expect((await run).success).toBe(false);
  expect(starts).toEqual([]);
  expect(ledger.mock.calls.filter(([r]) => r.toolName === parent)).toHaveLength(1);
}, 15_000);

it('uses four child slots and refuses excess submissions before dispatch', async () => {
  const { run } = await launch();
  const calls = Array.from({ length: 5 }, (_, i) => submit(reader, { label: String(i) }));
  await wait(() => starts.length >= 4);
  expect(starts).toHaveLength(4);
  held.get(starts[0])!();
  await wait(() => starts.length === 5);
  for (let i = 5; i <= SCRIPT_RUNTIME.PROGRAMMATIC_MAX_CHILDREN; i++) {
    calls.push(submit(reader, { label: String(i) }));
  }
  const results = await Promise.all(calls);
  expect(results.at(-1)).toMatchObject({ success: false, error: 'NESTED_CALL_STOPPED' });
  expect(starts).toHaveLength(5);
  expect(ends).toHaveLength(5);
  done();
  expect((await run).success).toBe(false);
});

it('releases the exclusive lock before a cancelled lazy loader returns', async () => {
  const { run } = await launch();
  let finishLoading!: () => void;
  delayWriterLoad = () => new Promise<void>(resolve => { finishLoading = resolve; });
  const w = submit(writer, { label: 'W' });
  const c = submit(reader, { label: 'C' });
  await wait(() => !!finishLoading);
  const manager = getWriteIsolationManager();
  const scope = getWriteIsolationScope(writer, {}, dir, 'execute')!;
  let acquired = false;
  const follower = manager.acquire(scope).then(release => { acquired = true; release(); });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(acquired).toBe(false);
  controller.abort();
  done();
  try {
    await vi.waitFor(() => expect(acquired, 'same scope still locked during lazy load').toBe(true));
  } finally {
    finishLoading();
    await new Promise<void>(resolve => setImmediate(resolve));
    held.get('W')?.();
  }
  await follower;
  expect((await Promise.all([w, c, run])).map(result => result.success)).toEqual([false, false, false]);
  expect(starts).toEqual([]);
});

it('retains the lock until a running handler actually unwinds', async () => {
  const { run } = await launch();
  const w = submit(writer, { label: 'slow' });
  await wait(() => held.has('slow'));
  controller.abort();
  const manager = getWriteIsolationManager();
  const scope = getWriteIsolationScope(writer, {}, dir, 'execute')!;
  let acquired = false;
  const follower = manager.acquire(scope).then(release => { acquired = true; release(); });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(acquired).toBe(false);
  held.get('slow')!();
  await follower;
  expect(ends).toEqual(['slow']);
  expect((await w).success).toBe(false);
  done();
  expect((await run).success).toBe(false);
});

it.each(['shared', 'deadline'] as const)('keeps %s cancellation after the first reader exits', async mode => {
  const { run } = await launch();
  const shared = new AbortController();
  const a = submit(reader, { label: 'A' }, {
    signal: shared.signal, deadline: mode === 'deadline' ? shared.signal : undefined,
  });
  const b = submit(reader, { label: 'B' }, mode === 'shared' ? { signal: shared.signal } : {});
  const w = submit(writer, { label: 'W' });
  await wait(() => held.has('A') && held.has('B'));
  const active = signals[starts.indexOf('B')];
  held.get('A')!();
  expect((await a).success).toBe(true);
  shared.abort();
  expect(active.aborted, 'B missed shared stop after A completed').toBe(true);
  expect((await b).success).toBe(false);
  expect((await w).success).toBe(false);
  expect((await submit(reader, { label: 'C' })).success).toBe(false);
  expect(starts.sort()).toEqual(['A', 'B']);
  expect(ends).toEqual(['A', 'B']);
  done();
  expect((await run).success).toBe(false);
  const scope = getWriteIsolationScope(writer, {}, dir, 'execute')!;
  (await getWriteIsolationManager().acquire(scope))();
});

it.each(['resolver', 'adapter'])('preserves ABORTED during lazy loading through the %s', async entry => {
  let finishLoading!: () => void;
  delayWriterLoad = () => new Promise<void>(resolve => { finishLoading = resolve; });
  const context = {
    workingDirectory: dir, requestPermission: async () => true, abortSignal: controller.signal,
  };
  const execution = entry === 'resolver'
    ? getToolResolver().execute(writer, {}, context)
    : executePocToolViaProtocol({ ...context, toolName: writer, params: {} });
  await wait(() => !!finishLoading);
  controller.abort();
  try {
    expect(await execution).toMatchObject({ success: false, metadata: { code: 'ABORTED' } });
  } finally {
    finishLoading();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  expect(starts).toEqual([]);
});
