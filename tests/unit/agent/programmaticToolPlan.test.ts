import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { beginToolPlanning, programCallFor } from '../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { pageAdapters, runCodeDeclaration } from '../../../src/host/tools/programmaticDeclaration';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { schemaToDefinition, getAllToolDefinitions, getLoadedDeferredToolDefinitions } from '../../../src/host/tools/dispatch/toolDefinitions';
import { getPtcProjectedTools } from '../../../src/host/tools/modules/multiagent/workflow.schema';
import { getSandboxManager } from '../../../src/host/sandbox/manager';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getToolDefinitionWithCloudMeta } from '../../../src/host/tools/dispatch/toolDefinitions';
import { INTERACTIVE_SCRIPT } from '../../../src/shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../src/shared/constants/scriptRuntime';
import { InteractiveTurn } from '../../../src/host/agent/scriptRuntime/interactiveTurn';
import { classifyExecutionPhase } from '../../../src/host/tools/executionPhase';
import { assertInputTokenBudget, estimateInferenceInputTokens } from '../../../src/host/agent/runtime/contextAssembly/inferenceInputBudget';
import { globSchema } from '../../../src/host/tools/modules/file/glob.schema';
import { readSchema } from '../../../src/host/tools/modules/file/read.schema';
import type { ProgramCall } from '../../../src/host/protocol/tools';

beforeEach(() => {
  vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'shadow');
  resetProtocolRegistry();
  resetToolSearchService();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetProtocolRegistry();
  resetToolSearchService();
});

function definition(name: string, cloud = '') {
  const schema = getProtocolRegistry().getSchemas().find(item => item.name === name);
  if (!schema) throw new Error('missing fixture schema ' + name);
  return schemaToDefinition(schema, { [name]: { description: cloud } });
}

function fixture(names = ['Read', 'Glob', 'Grep']) {
  const ctx = { runtime: {
    sessionId: 'session', workingDirectory: 'workspace',
    turn: TurnState.forTest({ currentTurnId: 'turn' }),
    control: ControlState.forTest(), artifact: ArtifactState.forTest(), messages: [],
  } } as unknown as ContextAssemblyCtx;
  const input = {
    tools: names.map(name => definition(name)), messages: [], requestId: 'request',
    provider: 'custom', model: 'fixture', supportsTool: true,
  };
  const planning = beginToolPlanning(ctx, input.tools);
  return { ctx, input, planning, read: () => planning.plan(input) };
}

it('keeps only trusted versioned candidates and projects adapted signatures without sending them', () => {
  const { input, read } = fixture();
  const first = read();
  const capable = process.allowedNodeEnvironmentFlags.has('--permission') && getSandboxManager().getStatus().available;
  expect(first.diagnostics).toMatchObject({
    mode: 'shadow', candidateCount: 2, adaptedCount: 2, parentAllowed: true, sent: false, executableCount: 0, projectedCount: capable ? 2 : 0,
  });
  expect(first.diagnostics.offReason).toBe(capable ? 'shadow' : 'platform');
  expect(first.sdk).toEqual(capable ? runCodeDeclaration.children.map(({ signature }) => signature) : []);
  expect(first.executable).toEqual([]);
  expect(first.tools).toEqual(input.tools);
  input.tools.reverse();
  input.tools[2] = definition('Read', 'cloud description');
  expect(read().diagnostics.candidateHash).toBe(first.diagnostics.candidateHash);
  expect(read().diagnostics.toolHash).not.toBe(first.diagnostics.toolHash);
  const sent = JSON.stringify(first.tools);
  expect(sent).not.toMatch(/ReadPage|GlobPage|run_code/);
  for (const { signature } of runCodeDeclaration.children) expect(sent).not.toContain(JSON.stringify(signature).slice(1, -1));
  input.tools.push({ ...definition('Grep'), aliases: ['read'] });
  expect(read().diagnostics.candidateCount).toBe(1);
  input.tools[1] = { ...definition('Glob'), mcpServer: 'external' };
  expect(read().diagnostics.offReason).toBe('children');
});

it('projects nothing for a candidate whose adapter is missing or of another version', () => {
  const adapters = pageAdapters as Map<ToolSchema, number>;
  const original = [...adapters];
  try {
    for (const [schema, version] of original) adapters.set(schema, version + 1);
    const { sdk, diagnostics } = fixture().read();
    expect(diagnostics).toMatchObject({ candidateCount: 2, adaptedCount: 0, projectedCount: 0 });
    expect(['adapter', 'platform']).toContain(diagnostics.offReason);
    expect(sdk).toEqual([]);
    adapters.clear();
    expect(fixture().read().diagnostics.adaptedCount).toBe(0);
  } finally {
    for (const [schema, version] of original) adapters.set(schema, version);
  }
});

it('keeps parent and child admission independent and budgets only the projection', () => {
  const { ctx, input, read } = fixture(['Read']);
  Object.assign(ctx.runtime, { allowedToolNames: ['Read'] });
  expect(read().diagnostics.offReason).toBe('parent');
  Object.assign(ctx.runtime, { allowedToolNames: ['run_code'] });
  expect(read().diagnostics.offReason).toBe('children');
  Object.assign(ctx.runtime, { allowedToolNames: ['run_code','Read'],
    inferenceOptions: { maxInputTokens: estimateInferenceInputTokens([], input.tools) } });
  expect(read().diagnostics.offReason).toBe('budget');
  input.supportsTool = false;
  expect(read().diagnostics).toMatchObject({ offReason:'model', candidateCount:0 });
  input.supportsTool = true;
  Object.assign(ctx.runtime, { channelGuest: { senderId:'guest' } });
  expect(read().diagnostics.offReason).toBe('scope');
  expect(input.tools.map(tool => tool.name)).toEqual(['Read']);
});

it('binds live calls, rejects replay, duplicate ids, revocation, stale turns and provider attempts', () => {
  const { ctx, input, planning } = fixture();
  const attempt = planning.observe(input);
  const call = { id:'parent', name:'run_code', arguments:{} };
  attempt.bind([call, { ...call }]);
  expect(attempt.bound(call)).toBeUndefined();
  attempt.bind([call]);
  expect(attempt.bound(call)?.scope).toMatchObject({ sessionId:'session',turnId:'turn',requestId:expect.any(String) });
  expect(attempt.bound({ ...call })).toBeUndefined();
  attempt.options.onToolDispatch('custom','second',false,[]);
  expect(attempt.bound(call)).toBeUndefined();
  const next = { ...call };
  attempt.bind([next]);
  expect(attempt.bound(next)?.diagnostics.offReason).toBe('model');
  attempt.options.onInferenceRetry({ provider:'custom',attempt:1,maxRetries:2,delayMs:0,kind:'timeout',error:'test' });
  expect(attempt.bound(next)).toBeUndefined();
  const retry = planning.observe(input);
  const live = { ...call };
  retry.bind([live]);
  Object.assign(ctx.runtime, { deniedToolNames:['Read'] });
  expect(retry.bound(live)).toBeUndefined();
  Object.assign(ctx.runtime, { deniedToolNames:[] });
  expect(retry.bound(live)).toBeUndefined();
  retry.bind([live]);
  expect(retry.bound(live)).toBeUndefined();
  const previous = { ...call };
  retry.bind([previous]);
  expect(retry.bound(previous)).toBeDefined();
  beginToolPlanning(ctx,input.tools);
  expect(retry.bound(previous)).toBeUndefined();
  expect(retry.bound(live)).toBeUndefined();
});

it('reserves the declaration without discovery, workflow projection, or execution', async () => {
  const registry = getProtocolRegistry();
  const declaration = registry.getDeclaration('run_code');
  expect(declaration).toMatchObject({ permissionLevel:'execute',requiresPermission:true,
    inputSchema:{additionalProperties:false,required:['code','purpose']} });
  expect(registry.has('run_code')).toBe(false);
  const { input, read } = fixture();
  input.tools.push({ ...definition('Grep'), name:'run_code' });
  expect(read().tools.map(tool => tool.name)).not.toContain('run_code');
  expect(read().diagnostics.parentAllowed).toBe(false);
  await expect(registry.resolve('run_code')).rejects.toThrow();
  const search = getToolSearchService();
  search.registerMCPTool({name:'run_code',source:'mcp',aliases:[],tags:[],shortDescription:'collision'});
  expect((await search.searchTools('select:run_code')).tools).toEqual([]);
  expect((await search.searchTools('select:code_execute')).tools[0].name).toBe('code_execute');
  expect(classifyExecutionPhase('code_execute')).toBe('execute');
  const executor = new ToolExecutor({workingDirectory:process.cwd(),requestPermission:async () => false});
  expect(await executor.execute('run_code',{}, {sessionId:'session'})).toMatchObject({
    success:false,metadata:{code:'TOOL_DISABLED_FOR_RUN'},
  });
  vi.stubEnv('CODE_AGENT_PTC_ENABLED','1');
  expect(fixture().read().diagnostics.mode).toBe('off');
  expect(getPtcProjectedTools().map(tool => tool.name)).not.toContain('run_code');
});

it('loads a deferred target for the next request without adding a child', async () => {
  const { input, ctx, read } = fixture(['Read','ToolSearch']);
  const before = read();
  expect(before.index).toContain('task_create');
  expect(before.index).not.toContain('run_code');
  await getToolSearchService().searchTools('select:task_create');
  const tools = [...input.tools,...getLoadedDeferredToolDefinitions()];
  const after = beginToolPlanning(ctx,tools).plan({ ...input,tools,requestId:'second' });
  expect(after.tools.some(tool => tool.name === 'task_create')).toBe(true);
  expect(after.diagnostics.toolHash).not.toBe(before.diagnostics.toolHash);
  expect(after.diagnostics.candidateHash).toBe(before.diagnostics.candidateHash);
});

describe('isolated test entry', () => {
  const ready = process.allowedNodeEnvironmentFlags.has('--permission') && getSandboxManager().getStatus().available;
  // The page adapters the host installs for Read and Glob, as they are at load. A case
  // that removes or changes one puts the real set back.
  const adapters = pageAdapters as Map<ToolSchema, number>;
  const installed = [...adapters];
  const install = () => {
    adapters.clear();
    for (const [schema, version] of installed) adapters.set(schema, version);
  };

  function open() {
    // The registry is built under the opt-in, so the program's executable side exists.
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'test');
    resetProtocolRegistry();
    install();
  }

  it('registers and sends the program only when an isolated run opts in', () => {
    for (const mode of [undefined, '0', '1', 'shadow']) {
      vi.stubEnv('CODE_AGENT_PTC_ENABLED', mode);
      resetProtocolRegistry();
      expect(getProtocolRegistry().has('run_code')).toBe(false);
      expect(getToolDefinitionWithCloudMeta('run_code')).toBeUndefined();
    }
    open();
    expect(getProtocolRegistry().has('run_code')).toBe(true);
    expect(getProtocolRegistry().getSchemas().find(item => item.name === 'run_code')).toBe(getProtocolRegistry().getDeclaration('run_code'));
    const { input, read } = fixture(['Read', 'Glob', 'Grep']);
    // Read and Glob, the two children the host has page adapters for.
    expect(read().diagnostics).toMatchObject({ mode: 'test', candidateCount: 2, adaptedCount: 2, sent: ready, executableCount: ready ? 2 : 0 });
    expect(read().diagnostics.offReason).toBe(ready ? 'test' : 'platform');
    if (!ready) return;
    const plan = read();
    expect(plan.executable).toEqual(['builtin:local:Glob:v1', 'builtin:local:Read:v1']);
    expect(plan.sdk).toEqual(runCodeDeclaration.children.map(child => child.signature));
    expect(plan.tools.slice(0, -1)).toEqual(input.tools);
    const entry = plan.tools.at(-1)!;
    expect(entry).toMatchObject({ name: 'run_code', requiresPermission: true, permissionLevel: 'execute' });
    expect(Object.keys(entry.inputSchema.properties!)).toEqual(['code', 'purpose', 'timeoutMs']);
    expect(entry.inputSchema.additionalProperties).toBe(false);
    expect(entry.description).toContain('await tools.<Name>(');
    expect(entry.description).toContain(`at most ${INTERACTIVE_SCRIPT.calls} tool calls`);
    // The children's signatures travel on the entry only, never on the tools themselves.
    expect(JSON.stringify(plan.tools.slice(0, -1))).not.toMatch(/coverage: \{/);
    // The runtime's full enumeration, the face inference.ts hands over when deferred
    // loading is off, lists the registered entry itself. That is not another tool
    // claiming its name: the entry is still sent, once, at the end of the face.
    const harness = fixture(['Read', 'Glob', 'Grep']);
    const face = getAllToolDefinitions();
    expect(face.filter(tool => tool.name === 'run_code')).toHaveLength(1);
    const whole = beginToolPlanning(harness.ctx, face).plan({ ...harness.input, tools: face });
    expect(whole.diagnostics).toMatchObject({ mode: 'test', parentAllowed: true, sent: true, offReason: 'test' });
    expect(whole.tools).toHaveLength(face.length);
    expect(whole.tools.filter(tool => tool.name === 'run_code')).toHaveLength(1);
    expect(whole.tools.at(-1)?.name).toBe('run_code');
    expect(whole.executable).toEqual(plan.executable);
    // Another tool that claims the entry's name beside the host's own still closes it.
    const rival = { ...definition('Grep'), name: 'run_code' };
    const collided = beginToolPlanning(harness.ctx, [...face, rival]).plan({ ...harness.input, tools: [...face, rival] });
    expect(collided.diagnostics).toMatchObject({ parentAllowed: false, sent: false, offReason: 'parent' });
    expect(collided.tools.some(tool => tool.name === 'run_code')).toBe(false);
    // An adapter gone: its child leaves the plan. With none left nothing is sent.
    adapters.delete(readSchema);
    expect(read().diagnostics).toMatchObject({ adaptedCount: 1, executableCount: 1 });
    expect(read().executable).toEqual(['builtin:local:Glob:v1']);
    adapters.delete(globSchema);
    expect(read().diagnostics).toMatchObject({ offReason: 'adapter', sent: false, executableCount: 0 });
    expect(read().tools).toEqual(input.tools);
    vi.stubEnv('CODE_AGENT_PTC_ENABLED', 'shadow');
    install();
    // Shadow keeps 01's meaning: counted, not sent.
    expect(fixture().read().diagnostics).toMatchObject({ mode: 'shadow', adaptedCount: 2, sent: false, projectedCount: 2, executableCount: 0 });
    expect(fixture().read().tools.some(tool => tool.name === 'run_code')).toBe(false);
  });

  it.runIf(ready).each([2, 1])('keeps the direct request sendable when the full program definition with %i adapters is one token over budget', adaptedCount => {
    open();
    const { ctx, input, read } = fixture(['Read', 'Glob']);
    // Read stays directly callable even if its SDK signature cannot be sent.
    if (adaptedCount === 1) adapters.delete(readSchema);
    try {
      const full = read();
      expect(full.diagnostics).toMatchObject({ sent: true, candidateCount: 2, adaptedCount });
      const exact = estimateInferenceInputTokens(input.messages, full.tools);
      const inferenceOptions = { maxInputTokens: exact };
      Object.assign(ctx.runtime, { inferenceOptions });
      expect(read().tools).toEqual(full.tools);
      assertInputTokenBudget(input.messages, full.tools, inferenceOptions);

      inferenceOptions.maxInputTokens = exact - 1;
      expect(() => assertInputTokenBudget(input.messages, full.tools, inferenceOptions)).toThrow(/input token budget exceeded/);
      const tight = read();
      assertInputTokenBudget(input.messages, tight.tools, inferenceOptions);
      expect(tight.diagnostics).toMatchObject({ offReason: 'budget', sent: false, projectedCount: 0, executableCount: 0 });
      expect(tight.tools).toEqual(input.tools);
      expect(tight.sdk).toEqual([]);
    } finally {
      install();
    }
  });

  it.runIf(ready)('hands a bound live call to execution once and settles it on drift or revocation', () => {
    open();
    const { ctx, input, planning } = fixture(['Read', 'Glob']);
    const attempt = planning.observe(input);
    const call = { id: 'parent', name: 'run_code', arguments: {} };
    expect(programCallFor(call)).toBeUndefined();
    expect(programCallFor({ ...call })).toBeUndefined();
    attempt.bind([call, { ...call }]);
    expect(programCallFor(call)).toBeUndefined();
    attempt.bind([call]);
    const held = programCallFor(call)!;
    expect(held.state()).toBe('valid');
    expect(held.spent()).toBe(false);
    expect(held.parentCallId).toBe('parent');
    const plan = held.take()!;
    expect(held.spent()).toBe(true);
    // The request's children, in the order the declaration lists them.
    expect(plan.children).toEqual(['Glob', 'Read']);
    expect(plan.scope).toMatchObject({ sessionId: 'session', turnId: 'turn', workspace: 'workspace' });
    expect(plan.turn).toBeInstanceOf(InteractiveTurn);
    expect(held.take()).toBeUndefined();
    // Taken once: the engine will not find this call's binding again.
    expect(programCallFor(call)).toBeUndefined();
    expect(held.state()).toBe('valid');
    // One budget per run: a later program in the same run spends what this one spent.
    const turnState = ctx.runtime.turn;
    const second = { ...call };
    const later = planning.observe(input);
    later.bind([second]);
    expect(programCallFor(second)!.take()!.turn).toBe(plan.turn);
    turnState.beginRun('next');
    turnState.beginTurn('turn-2', 'span-2');
    const third = { ...call };
    const next = planning.observe({ ...input, requestId: 'after-run' });
    next.bind([third]);
    expect(programCallFor(third)!.state()).toBe('valid');
    expect(programCallFor(third)!.take()!.turn).not.toBe(plan.turn);

    type Move = (ctx2: ContextAssemblyCtx, held?: ProgramCall) => void;
    const drift = (move: Move) => {
      const { ctx: other, input: fresh, planning: session } = fixture(['Read']);
      const live = { ...call };
      const handle = programCallFor(live);
      expect(handle).toBeUndefined();
      session.observe(fresh).bind([live]);
      const heldCall = programCallFor(live)!;
      expect(heldCall.state()).toBe('valid');
      move(other, heldCall);
      expect(heldCall.state()).toBe('drift');
      expect(heldCall.take()).toBeUndefined();
      expect(programCallFor(live)).toBeUndefined();
    };
    drift(ctx2 => ctx2.runtime.turn.beginTurn('turn-2', 'span-2'));
    drift(ctx2 => { Object.assign(ctx2.runtime, { workingDirectory: 'elsewhere' }); });
    drift(ctx2 => { ctx2.runtime.control.markCancelled(); });
    // The registry moved: the adapter left, changed version, or another schema claims the child's name.
    drift(() => { adapters.delete(readSchema); });
    install();
    drift(() => { adapters.set(readSchema, SCRIPT_RUNTIME.PROGRAMMATIC_VERSION + 1); });
    install();
    const registry = getProtocolRegistry();
    const loader = async () => (await import('../../../src/host/tools/modules/file/read')).readModule;
    drift(() => { registry.register({ ...readSchema, name: 'ReadCopy', aliases: ['read'] }, loader); });
    registry.unregister('ReadCopy');

    const revoked = (move: Move) => {
      const { ctx: other, input: fresh, planning: session } = fixture(['Read']);
      const live = { ...call };
      session.observe(fresh).bind([live]);
      const heldCall = programCallFor(live)!;
      expect(heldCall.state()).toBe('valid');
      move(other);
      expect(heldCall.state()).toBe('revoked');
      expect(heldCall.take()).toBeUndefined();
      expect(programCallFor(live)).toBeUndefined();
    };
    revoked(ctx2 => { Object.assign(ctx2.runtime, { deniedToolNames: ['Read'] }); });
    revoked(ctx2 => { Object.assign(ctx2.runtime, { allowedToolNames: ['Glob'] }); });
    revoked(ctx2 => { Object.assign(ctx2.runtime, { channelGuest: { senderId: 'guest' } }); });
    expect(programCallFor({ ...call })).toBeUndefined();
  });
});
