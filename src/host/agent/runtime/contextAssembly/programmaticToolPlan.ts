import { randomUUID } from 'node:crypto';
import { INTERACTIVE_SCRIPT } from '../../../../shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../../shared/constants/scriptRuntime';
import type { ToolCall, ToolDefinition } from '../../../../shared/contract';
import type { ModelMessage, InferenceOptions } from '../../../model/types';
import type { ProgramBudget, ProgramCall, ProgramPlan, ToolSchema } from '../../../protocol/tools';
import { InteractiveTurn } from '../../scriptRuntime/interactiveTurn';
import { isEmergencyStopActive } from '../../../security/emergencyStop';
import { getToolSearchService } from '../../../services/toolSearch/toolSearchService';
import { resolveToolAlias } from '../../../services/toolSearch/deferredTools';
import { definitionOrigin, schemaToDefinition } from '../../../tools/dispatch/toolDefinitions';
import { isolatedProgramTest, pageAdapters, runCodeDeclaration } from '../../../tools/programmaticDeclaration';
import { getProtocolDeclaration, getProtocolToolSchemas } from '../../../tools/protocolToolRegistration';
import { filterToolDefinitionsByStrictSkillBoundary } from '../../../tools/skillBoundaryScope';
import { filterToolDefinitionsByWorkbenchScope, isToolNameAllowedByWorkbenchScope } from '../../../tools/workbenchToolScope';
import { filterToolsByRunPolicy } from '../toolRunPolicy';
import { fingerprintToolTable } from '../toolTableFingerprint';
import { filterToolsForArtifactRepair } from './inferenceArtifactRepair';
import { resolveContextWindow, resolveModelMaxOutputTokens } from '../../../model/modelLimits';
import { resolveArchivePrincipal } from '../../../utils/toolResultSpill';
import { estimateInferenceInputTokens } from './inferenceInputBudget';
import { logger, type ContextAssemblyCtx } from './shared';

const parent = SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
const version = SCRIPT_RUNTIME.PROGRAMMATIC_VERSION;

// off computes nothing. shadow computes the plan and sends nothing. test, which only an
// isolated Vitest run can select, may also send the entry once every check holds.
type Mode = 'off' | 'shadow' | 'test';
const modeOf = (): Mode => isolatedProgramTest() ? 'test'
  : process.env.CODE_AGENT_PTC_ENABLED === 'shadow' ? 'shadow' : 'off';
type Standing = ReturnType<ProgramCall['state']>;
const canonical = (name: string) => {
  const resolved = resolveToolAlias(name.trim());
  return typeof resolved === 'string' ? resolved.toLowerCase() : name.trim().toLowerCase();
};

// Model-visible only inside an isolated test run. Every number comes from the shared constants.
function entryDescription(sdk: readonly string[]): string {
  return [
    runCodeDeclaration.description,
    '`code` is the body of one async function. Await every tool call and deliver data only with `return`, as a JSON value.',
    'Call the tools below as `await tools.<Name>({ ... })`. Nothing else exists in scope: no imports, files, network, processes, timers, randomness, background work or further programs.',
    '`purpose` is one short sentence for the person who approves the run. `timeoutMs` optionally lowers the time budget.',
    `Limits per call: at most ${INTERACTIVE_SCRIPT.calls} tool calls, at most ${INTERACTIVE_SCRIPT.concurrency} in flight, at most ${INTERACTIVE_SCRIPT.outputBytes} bytes returned.`,
    ...sdk,
  ].join('\n');
}

// One host-owned budget per run. Every program the run starts spends it, so splitting
// work into several programs cannot multiply the limits.
const budgets = new WeakMap<object, InteractiveTurn>();
function budgetFor(run: object): ProgramBudget {
  let turn = budgets.get(run);
  if (!turn) {
    turn = new InteractiveTurn();
    budgets.set(run, turn);
  }
  return turn;
}

const active = new WeakMap<object, object>();
// Null permanently retires a live object without retaining its plan. Weak keys
// release both active and revoked entries when the response is collected.
const bindings = new WeakMap<ToolCall, { plan: Plan; parentCallId: string; call?: ProgramCall } | null>();

function admitted(ctx: ContextAssemblyCtx, definitions: ToolDefinition[]) {
  const { runtime } = ctx;
  const strict = runtime.turn.skillToolBoundary;
  if (strict?.strict && !strict.allowedTools.length) return [];
  const scoped = filterToolDefinitionsByWorkbenchScope(definitions, runtime.toolScope);
  const narrowed = filterToolDefinitionsByStrictSkillBoundary(scoped, strict);
  return filterToolsForArtifactRepair(filterToolsByRunPolicy(narrowed, runtime), ctx);
}

function searchIndex(ctx: ContextAssemblyCtx, tools: ToolDefinition[]) {
  const { runtime } = ctx;
  if (!tools.some(tool => tool.name === 'ToolSearch')) return [];
  // Non-guests can still discover delegation targets outside the direct face.
  const names = getToolSearchService().getSearchIndex({
    sessionId: runtime.sessionId, toolScope: runtime.toolScope, deniedToolNames: runtime.deniedToolNames,
  }).map(meta => meta.name).filter(name => isToolNameAllowedByWorkbenchScope(name, runtime.toolScope));
  const allowed = new Set(runtime.allowedToolNames?.map(name => name.toLowerCase()));
  return [...new Set(names.filter(name => !runtime.channelGuest || allowed.has(name.toLowerCase())))].sort();
}

function claims(tool: Pick<ToolSchema, 'name' | 'aliases'>, name: string) {
  return [tool.name, ...(tool.aliases ?? [])].some(alias => canonical(alias) === canonical(name));
}

// Children whose request definition is the declared schema. `installed` also requires a
// page adapter at the declared version: a searchable name or a direct handler alone is
// never evidence of one.
function trusted(tools: ToolDefinition[], original: ToolDefinition[], installed: boolean) {
  const schemas = getProtocolToolSchemas();
  return runCodeDeclaration.children.filter(policy => {
    const { schema } = policy;
    const selected = tools.find(tool => tool.name === schema.name);
    return policy.version === version && policy.scope === 'workspace'
      && policy.effect === 'read' && schema.permissionLevel === 'read'
      && (!installed || pageAdapters.get(schema) === version)
      && selected && !selected.mcpServer && definitionOrigin(selected) === schema && schemas.includes(schema)
      && selected.inputSchema === schema.inputSchema && selected.outputSchema === schema.outputSchema
      && original.filter(tool => claims(tool, schema.name)).length === 1
      && !schemas.some(other => other !== schema && claims(other, schema.name));
  }).map(child => ({
    schema: child.schema, identity: `builtin:local:${child.schema.name}:v${version}`, signature: child.signature,
  }));
}

function candidates(ctx: ContextAssemblyCtx, tools: ToolDefinition[], original: ToolDefinition[], installed: boolean) {
  const declared = trusted(tools, original, installed);
  const allowed = admitted(ctx, tools.filter(tool => declared.some(child => child.schema.name === tool.name)));
  return declared.filter(child => allowed.some(tool => tool.name === child.schema.name));
}

type Plan = ReturnType<typeof assemble>;
type Input = {
  requestId: string;
  provider: string;
  model: string;
  messages: ModelMessage[];
  tools: ToolDefinition[];
  supportsTool: boolean;
};

function assemble(ctx: ContextAssemblyCtx, input: Input, original: ToolDefinition[]) {
  const { runtime } = ctx;
  const { requestId, provider, model, messages, supportsTool } = input;
  const mode = modeOf();
  const tools = input.tools.filter(tool => tool.name.trim().toLowerCase() !== parent);
  const index = mode !== 'off' && supportsTool ? searchIndex(ctx, tools) : [];
  const scope = {
    sessionId: runtime.sessionId, turnId: runtime.turn.currentTurnId, requestId,
    workspace: runtime.workingDirectory, provider, model,
    principalId: resolveArchivePrincipal({ agentId: runtime.agentId, channelGuest: runtime.channelGuest }),
  };
  const declaration = mode !== 'off' ? getProtocolDeclaration(parent) : undefined;
  // Another tool claiming the entry's name closes it. The entry's own registered
  // definition is not another tool: the runtime's full enumeration lists it in an
  // isolated test run, and sending the entry is still this plan's decision alone.
  const rivalling = original.filter(tool => claims(tool, parent) && definitionOrigin(tool) !== runCodeDeclaration);
  const parentAdmitted = () => declaration === runCodeDeclaration && !rivalling.length
    && admitted(ctx, [schemaToDefinition(declaration, {})]).length === 1;
  const parentAllowed = parentAdmitted();
  const facing = declaration === runCodeDeclaration && supportsTool && tools.length;
  const selected = facing ? candidates(ctx, tools, original, false) : [];
  const adapted = facing ? candidates(ctx, tools, original, true) : [];
  // Estimate the exact definition we would send, including only installed SDK
  // signatures. Shadow estimates the same projection but never sends it.
  const signatures = adapted.map(child => child.signature);
  const toolsWithEntry = adapted.length > 0
    ? [...tools, schemaToDefinition({ ...runCodeDeclaration, description: entryDescription(signatures) }, {})]
    : undefined;
  const limit = runtime.inferenceOptions?.maxInputTokens;
  // Without an entry there is no program to budget, so ordinary requests skip the estimate.
  const estimatedInputTokens = toolsWithEntry ? estimateInferenceInputTokens(messages, toolsWithEntry) : 0;
  const overBudget = Boolean(limit && limit > 0 && toolsWithEntry && estimatedInputTokens > limit);
  const contextCeiling = limit && limit > 0
    ? limit
    : Math.max(
        0,
        resolveContextWindow(model, provider) - resolveModelMaxOutputTokens(model, provider),
      );
  const remainingTokens = Math.max(0, contextCeiling - estimatedInputTokens);
  // A token covers at least one byte, so this many bytes can never exceed the remaining tokens.
  // An average ratio would overshoot on dense text, and the next request would be refused.
  const remainingOutputBytes = Math.min(INTERACTIVE_SCRIPT.outputBytes, remainingTokens);
  function reason() {
    if (mode === 'off') return 'configuration';
    if (runtime.channelGuest || runtime.unattendedTurn || runtime.auxiliaryRun || runtime.budgetScope === 'unattended'
      || !scope.requestId || !scope.sessionId || !scope.turnId || !scope.workspace) return 'scope';
    if (!supportsTool || !tools.length || runtime.control.forceFinalResponseReason) return 'model';
    if (!parentAllowed) return 'parent';
    if (!selected.length) return 'children';
    if (overBudget) return 'budget';
    if (!InteractiveTurn.supported()) return 'platform';
    if (!adapted.length) return 'adapter';
    return mode;
  }
  // The first closing reason, or else the mode itself: the whole plan holds.
  const offReason = reason();
  const projected = offReason === mode ? adapted : [];
  const sdk = offReason === mode ? signatures : [];
  // Only an isolated test run sends the entry, after every other tool at a fixed place.
  const sentTools = mode === 'test' && offReason === mode ? toolsWithEntry : undefined;
  const sent = sentTools !== undefined;
  const executable = sent ? projected.map(child => child.identity) : [];
  // What an executing program may still use. Cheap enough to poll: the registry and the
  // run's admission, never the request assembly or its token estimate.
  const program = sent ? {
    children: projected.map(child => child.schema.name),
    intact: () => projected.every(child => pageAdapters.get(child.schema) === version
      && getProtocolToolSchemas().includes(child.schema)
      && !getProtocolToolSchemas().some(other => other !== child.schema && claims(other, child.schema.name))),
    admitted: () => parentAdmitted() && !isEmergencyStopActive()
      && admitted(ctx, tools.filter(tool => projected.some(child => child.schema.name === tool.name))).length === projected.length,
  } : undefined;
  const diagnostics = {
    mode, version, offReason, parentAllowed, candidateCount: selected.length, adaptedCount: adapted.length,
    candidateHash: fingerprintToolTable(selected.map(child => ({ name: child.identity, description: child.signature }))),
    projectedCount: sdk.length, sent, executableCount: executable.length,
    toolHash: fingerprintToolTable(supportsTool ? tools : []),
    searchHash: fingerprintToolTable(index.map(name => ({ name }))),
  };
  return { scope, tools: sentTools ?? tools, index, sdk, executable, diagnostics, supportsTool, program, remainingOutputBytes };
}

/**
 * Engine handoff for one declared parent call. Only the live response object that
 * carried the call can hold a plan; a copy, a replay or a rebuilt call gets nothing.
 */
export function programCallFor(call: ToolCall): ProgramCall | undefined {
  return bindings.get(call)?.call;
}

export type PlanDiagnostics = Plan['diagnostics'];

// A fresh owner per assembly invalidates previous requests, including after
// compaction. Only live response objects can carry a binding, never JSON IDs.
export function beginToolPlanning(ctx: ContextAssemblyCtx, original: ToolDefinition[]) {
  const owner = {};
  const { runtime } = ctx;
  active.set(runtime.turn, owner);
  const isCurrent = ({ scope }: Plan) => modeOf() !== 'off' && active.get(runtime.turn) === owner
    && scope.turnId === runtime.turn.currentTurnId && scope.sessionId === runtime.sessionId
    && scope.workspace === runtime.workingDirectory && !runtime.control.isCancelled && !runtime.control.isInterrupted;
  const plan = (input: Input) => assemble(ctx, input, original);
  // The execution side of a binding. Standing is re-read on every poll and settles a
  // program the moment its request, registry or admission moves; a settled call never
  // stands again. `live` says whether the bound request is still the one being observed:
  // a provider redispatch or retry supersedes it, and everything it bound is drift from
  // that moment, handles already handed to execution included.
  const hold = (current: Plan, call: ToolCall, live: (plan: Plan) => boolean): ProgramCall => {
    let taken = false;
    const state = (): Standing => {
      const { program } = current;
      // The opt-in is read on every check, as part of what admits a program. Withdrawn
      // to shadow or to off while a program runs, it ends that program as revoked,
      // whatever else still holds: shadow may keep observing, never keep one executing.
      const standing: Standing = !program ? 'drift'
        : !isolatedProgramTest() ? 'revoked'
        : program.intact() && live(current) && isCurrent(current) ? program.admitted() ? 'valid' : 'revoked'
        : 'drift';
      if (standing !== 'valid') bindings.set(call, null);
      return standing;
    };
    return {
      parentCallId: call.id,
      state,
      spent: () => taken,
      take() {
        const { program, scope } = current;
        if (taken || !program || state() !== 'valid') return undefined;
        taken = true;
        // One live call starts one program: the engine never finds this binding again.
        bindings.set(call, null);
        return {
          children: program.children,
          turn: budgetFor(runtime.turn.runScope),
          remainingOutputBytes: current.remainingOutputBytes,
          scope,
        } satisfies ProgramPlan;
      },
    };
  };
  function bind(current: Plan, calls: ToolCall[], live: (plan: Plan) => boolean) {
    if (!isCurrent(current) || !live(current)) return;
    for (const call of calls) {
      if (call.name !== parent || !call.id || calls.filter(other => other.id === call.id).length !== 1
        || bindings.has(call)) continue;
      bindings.set(call, { plan: current, parentCallId: call.id, call: hold(current, call, live) });
    }
  }
  function observe(input: Input, options?: InferenceOptions) {
    let current = plan({ ...input, requestId: randomUUID() });
    // Only the request being observed now stands. Dispatch replaces it below; what the
    // previous request bound reads as drift from then on, whoever holds it.
    const live = (plan: Plan) => plan === current;
    let latest = input;
    const dispatch: NonNullable<InferenceOptions['onToolDispatch']> = (provider, model, supportsTool, messages) => {
      latest = { ...input, requestId: randomUUID(), provider, model, supportsTool, messages };
      current = plan(latest);
      logger.debug('[PTC] provider plan', { assemblyId: input.requestId, requestId: latest.requestId, ...current.diagnostics });
    };
    function bound(call: ToolCall) {
      const stored = bindings.get(call);
      if (stored?.plan !== current) return;
      const fresh = plan(latest);
      if (!isCurrent(current) || call.id !== stored.parentCallId || call.name !== parent
        || !fresh.diagnostics.parentAllowed || fresh.diagnostics.candidateHash !== current.diagnostics.candidateHash
        || fresh.diagnostics.offReason !== current.diagnostics.offReason) {
        bindings.set(call, null);
        return;
      }
      return current;
    }
    return {
      bound,
      options: {
        ...options, onToolDispatch: dispatch,
        onInferenceRetry(info) {
          dispatch(info.provider, info.model ?? current.scope.model, current.supportsTool, latest.messages);
          options?.onInferenceRetry?.(info);
        },
      } satisfies InferenceOptions,
      bind(calls: ToolCall[]) {
        bind(current, calls, live);
        for (const call of calls) {
          if (call.name === parent) logger.debug('[PTC] unsent parent rejected', {
            requestId: current.scope.requestId, bound: Boolean(bound(call)),
          });
        }
      },
    };
  }
  return { plan, observe, observed: modeOf() !== 'off' };
}
