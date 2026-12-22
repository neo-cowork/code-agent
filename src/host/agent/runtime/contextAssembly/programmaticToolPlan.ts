import { randomUUID } from 'node:crypto';
import { SCRIPT_RUNTIME } from '../../../../shared/constants/scriptRuntime';
import type { ToolCall, ToolDefinition } from '../../../../shared/contract';
import type { ModelMessage, InferenceOptions } from '../../../model/types';
import type { ToolSchema } from '../../../protocol/tools';
import { getSandboxManager } from '../../../sandbox/manager';
import { getToolSearchService } from '../../../services/toolSearch/toolSearchService';
import { resolveToolAlias } from '../../../services/toolSearch/deferredTools';
import { definitionOrigin, schemaToDefinition } from '../../../tools/dispatch/toolDefinitions';
import { readSchema } from '../../../tools/modules/file/read.schema';
import { globSchema } from '../../../tools/modules/file/glob.schema';
import { runCodeSchema } from '../../../tools/modules/multiagent/runCode.schema';
import { getProtocolDeclaration, getProtocolToolSchemas } from '../../../tools/protocolToolRegistration';
import { filterToolDefinitionsByStrictSkillBoundary } from '../../../tools/skillBoundaryScope';
import { filterToolDefinitionsByWorkbenchScope, isToolNameAllowedByWorkbenchScope } from '../../../tools/workbenchToolScope';
import { filterToolsByRunPolicy } from '../toolRunPolicy';
import { fingerprintToolTable } from '../toolTableFingerprint';
import { filterToolsForArtifactRepair } from './inferenceArtifactRepair';
import { estimateInferenceInputTokens } from './inferenceInputBudget';
import { logger, type ContextAssemblyCtx } from './shared';

const parent = SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
const version = SCRIPT_RUNTIME.PROGRAMMATIC_VERSION;

const shadow = () => process.env.CODE_AGENT_PTC_ENABLED === 'shadow';
const canonical = (name: string) => {
  const resolved = resolveToolAlias(name.trim());
  return typeof resolved === 'string' ? resolved.toLowerCase() : name.trim().toLowerCase();
};

// No structured page adapters are installed until 03B. A direct handler or
// a searchable name is never evidence of a working page adapter.
const adapterVersions = new Map<ToolSchema, number>();
const active = new WeakMap<object, object>();
const bindings = new WeakMap<ToolCall, { plan: Plan; parentCallId: string }>();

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

function candidates(ctx: ContextAssemblyCtx, tools: ToolDefinition[], original: ToolDefinition[]) {
  const schemas = getProtocolToolSchemas();
  const trusted = [globSchema, readSchema].filter(schema => {
    const policy = schema.programmatic;
    const selected = tools.find(tool => tool.name === schema.name);
    return policy?.caller === parent && policy.version === version && policy.scope === 'workspace'
      && policy.effect === 'read' && schema.permissionLevel === 'read'
      && selected && !selected.mcpServer && definitionOrigin(selected) === schema && schemas.includes(schema)
      && selected.inputSchema === schema.inputSchema && selected.outputSchema === schema.outputSchema
      && original.filter(tool => claims(tool, schema.name)).length === 1
      && !schemas.some(other => other !== schema && claims(other, schema.name));
  });
  const allowed = admitted(ctx, tools.filter(tool => trusted.some(schema => schema.name === tool.name)));
  return trusted.flatMap(schema => schema.programmatic && allowed.some(tool => tool.name === schema.name) ? [{
    schema, identity: `builtin:local:${schema.name}:v${version}`,
    signature: schema.programmatic.signature,
  }] : []);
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
  const mode = shadow() ? 'shadow' : 'off';
  const tools = input.tools.filter(tool => tool.name.trim().toLowerCase() !== parent);
  const index = mode === 'shadow' && supportsTool ? searchIndex(ctx, tools) : [];
  const scope = {
    sessionId: runtime.sessionId, turnId: runtime.turn.currentTurnId, requestId,
    workspace: runtime.workingDirectory, provider, model,
  };
  const declaration = mode === 'shadow' && getProtocolDeclaration(parent);
  const parentAllowed = declaration === runCodeSchema && !original.some(tool => claims(tool, parent))
    && admitted(ctx, [schemaToDefinition(declaration, {})]).length === 1;
  const selected = mode === 'shadow' && supportsTool && tools.length ? candidates(ctx, tools, original) : [];
  // These signatures are for a local cost estimate only. Never attach them
  // to the direct definitions or persist them alongside request diagnostics.
  const estimate = { ...runCodeSchema, description: [
    runCodeSchema.description, ...selected.map(child => child.signature),
  ].join('\n') };
  const limit = runtime.inferenceOptions?.maxInputTokens;
  const overBudget = limit && limit > 0 && selected.length > 0
    && estimateInferenceInputTokens(messages, [...tools, schemaToDefinition(estimate, {})]) > limit;
  const adapted = selected.filter(child => adapterVersions.get(child.schema) === version);
  function reason() {
    if (mode === 'off') return 'configuration';
    if (runtime.channelGuest || runtime.unattendedTurn || runtime.auxiliaryRun || runtime.budgetScope === 'unattended'
      || !scope.requestId || !scope.sessionId || !scope.turnId || !scope.workspace) return 'scope';
    if (!supportsTool || !tools.length || runtime.control.forceFinalResponseReason) return 'model';
    if (!parentAllowed) return 'parent';
    if (!selected.length) return 'children';
    if (overBudget) return 'budget';
    if (!process.allowedNodeEnvironmentFlags.has('--permission') || !getSandboxManager().getStatus().available) return 'platform';
    if (!adapted.length) return 'adapter';
    return 'shadow';
  }
  const offReason = reason();
  const projected = offReason === 'shadow' ? adapted : [];
  const sdk = projected.map(child => child.signature);
  // The host currently has no dispatch mode for this declaration.
  const sent = tools.some(tool => tool.name === parent);
  const executable = sent ? projected.map(child => child.identity) : [];
  const diagnostics = {
    mode, version, offReason, parentAllowed, candidateCount: selected.length, adaptedCount: adapted.length,
    candidateHash: fingerprintToolTable(selected.map(child => ({ name: child.identity, description: child.signature }))),
    projectedCount: sdk.length, sent, executableCount: executable.length,
    toolHash: fingerprintToolTable(supportsTool ? tools : []),
    searchHash: fingerprintToolTable(index.map(name => ({ name }))),
  };
  return { scope, tools, index, sdk, executable, diagnostics, supportsTool };
}

export type PlanDiagnostics = Plan['diagnostics'];

// A fresh owner per assembly invalidates previous requests, including after
// compaction. Only live response objects can carry a binding, never JSON IDs.
export function beginToolPlanning(ctx: ContextAssemblyCtx, original: ToolDefinition[]) {
  const owner = {};
  const { runtime } = ctx;
  active.set(runtime.turn, owner);
  const isCurrent = ({ scope }: Plan) => shadow() && active.get(runtime.turn) === owner
    && scope.turnId === runtime.turn.currentTurnId && scope.sessionId === runtime.sessionId
    && scope.workspace === runtime.workingDirectory && !runtime.control.isCancelled && !runtime.control.isInterrupted;
  const plan = (input: Input) => assemble(ctx, input, original);
  function bind(current: Plan, calls: ToolCall[]) {
    if (!isCurrent(current)) return;
    for (const call of calls) {
      if (call.name !== parent || !call.id || calls.filter(other => other.id === call.id).length !== 1
        || bindings.has(call)) continue;
      bindings.set(call, { plan: current, parentCallId: call.id });
    }
  }
  function observe(input: Input, options?: InferenceOptions) {
    let current = plan({ ...input, requestId: randomUUID() });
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
        bindings.delete(call);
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
        bind(current, calls);
        for (const call of calls) {
          if (call.name === parent) logger.debug('[PTC] unsent parent rejected', {
            requestId: current.scope.requestId, bound: Boolean(bound(call)),
          });
        }
      },
    };
  }
  return { plan, observe, shadow: shadow() };
}
