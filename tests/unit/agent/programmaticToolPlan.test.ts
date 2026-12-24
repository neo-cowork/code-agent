import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { beginToolPlanning } from '../../../src/host/agent/runtime/contextAssembly/programmaticToolPlan';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { pageAdapters, runCodeDeclaration } from '../../../src/host/tools/programmaticDeclaration';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { schemaToDefinition, getLoadedDeferredToolDefinitions } from '../../../src/host/tools/dispatch/toolDefinitions';
import { getPtcProjectedTools } from '../../../src/host/tools/modules/multiagent/workflow.schema';
import { getSandboxManager } from '../../../src/host/sandbox/manager';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { classifyExecutionPhase } from '../../../src/host/tools/executionPhase';
import { estimateInferenceInputTokens } from '../../../src/host/agent/runtime/contextAssembly/inferenceInputBudget';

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
