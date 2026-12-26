import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TOOL_COMPANIONS,
  projectActiveToolDefinitions,
  resolveActiveToolSet,
  sortToolDefinitionsDeterministically,
} from '../../../src/host/tools/activeToolSet';

const cmpTool = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
import { ToolRegistry } from '../../../src/host/tools/registry';
import { registerMigratedTools } from '../../../src/host/tools/modules';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import {
  getLoadedDeferredToolDefinitions,
  readDeferredToolInjectionSchemas,
} from '../../../src/host/tools/dispatch/toolDefinitions';

vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({
    getAllToolMeta: () => ({}),
  }),
}));

vi.mock('../../../src/host/mcp', () => ({
  getMCPClient: () => ({
    getToolDefinitions: () => [],
  }),
}));

function registeredCatalog(): Set<string> {
  const registry = new ToolRegistry();
  // darwin + crossSessionDelegationEnabled=true yields the full registered protocol superset.
  registerMigratedTools(registry, 'darwin', true);
  return new Set(registry.getSchemas().map((schema) => schema.name));
}

describe('TOOL_COMPANIONS registry contract', () => {
  it('declares only tool names that actually exist in Neo protocol registry', () => {
    const catalog = registeredCatalog();
    expect(catalog.size).toBeGreaterThan(100);

    const missingParents = Object.keys(TOOL_COMPANIONS).filter((name) => !catalog.has(name));
    const missingCompanions: Array<{ parent: string; companion: string }> = [];
    for (const [parent, companions] of Object.entries(TOOL_COMPANIONS)) {
      for (const companion of companions) {
        if (!catalog.has(companion)) {
          missingCompanions.push({ parent, companion });
        }
      }
    }

    expect(missingParents).toEqual([]);
    expect(missingCompanions).toEqual([]);
  });

  it('has no duplicate companion entries or self-dependencies', () => {
    for (const [parent, companions] of Object.entries(TOOL_COMPANIONS)) {
      expect(companions.includes(parent), `${parent} must not list itself`).toBe(false);
      expect(new Set(companions).size, `${parent} has duplicate companions`).toBe(companions.length);
    }
  });
});

describe('resolveActiveToolSet', () => {
  it('expands direct companions for real Neo tool pairs', () => {
    const catalog = registeredCatalog();

    const bash = resolveActiveToolSet({ requestedTools: ['Bash'], catalog });
    expect(bash.activeTools).toEqual(['Bash', 'Process']);
    expect(bash.addedCompanions).toEqual(['Process']);
    expect(bash.blockedCompanions).toEqual([]);

    const termWrite = resolveActiveToolSet({ requestedTools: ['terminal_write'], catalog });
    expect(termWrite.activeTools).toEqual(['terminal_read', 'terminal_wait', 'terminal_write']);
    expect(termWrite.addedCompanions).toEqual(['terminal_read', 'terminal_wait']);

    const spawn = resolveActiveToolSet({ requestedTools: ['spawn_agent'], catalog });
    expect(spawn.activeTools).toEqual(['close_agent', 'collect_agent', 'spawn_agent', 'wait_agent']);

    const plan = resolveActiveToolSet({ requestedTools: ['enter_plan_mode'], catalog });
    expect(plan.activeTools).toEqual(['enter_plan_mode', 'exit_plan_mode']);

    const taskCreate = resolveActiveToolSet({ requestedTools: ['task_create'], catalog });
    expect(taskCreate.activeTools).toEqual(['task_create', 'task_update']);

    const tmeet = resolveActiveToolSet({ requestedTools: ['tmeetRecordList'], catalog });
    expect(tmeet.activeTools).toEqual(['tmeetRecordList', 'tmeetRecordRead']);

    const feishu = resolveActiveToolSet({ requestedTools: ['feishuMinutesSearch'], catalog });
    expect(feishu.activeTools).toEqual(['feishuMinutesRead', 'feishuMinutesSearch']);
  });

  it('computes transitive companion closure without infinite loops on cycles', () => {
    const catalog = new Set(['A', 'B', 'C', 'D', 'Unrelated']);
    const companions = {
      A: ['B'],
      B: ['C', 'A'], // cycle back to A
      C: ['D'],
      D: ['B'], // cycle back to B
    };

    const resolution = resolveActiveToolSet({
      requestedTools: ['A'],
      catalog,
      companions,
    });

    expect(resolution.activeTools).toEqual(['A', 'B', 'C', 'D']);
    expect(resolution.seedTools).toEqual(['A']);
    expect(resolution.addedCompanions).toEqual(['B', 'C', 'D']);
    expect(resolution.blockedCompanions).toEqual([]);
    expect(resolution.excludedRequested).toEqual([]);

    // Real Neo cycle: tmeetRecordList <-> tmeetRecordRead
    const realCycle = resolveActiveToolSet({
      requestedTools: ['tmeetRecordList'],
      catalog: registeredCatalog(),
    });
    expect(realCycle.activeTools).toEqual(['tmeetRecordList', 'tmeetRecordRead']);
    expect(realCycle.addedCompanions).toEqual(['tmeetRecordRead']);
  });

  it('respects disallowed tools and reports blocked companions explicitly', () => {
    const catalog = registeredCatalog();

    const resolution = resolveActiveToolSet({
      requestedTools: ['terminal_write'],
      catalog,
      disallowed: ['TERMINAL_WAIT'], // case-insensitive deny matching runToolPolicy
    });

    expect(resolution.activeTools).toEqual(['terminal_read', 'terminal_write']);
    expect(resolution.addedCompanions).toEqual(['terminal_read']);
    expect(resolution.blockedCompanions).toEqual([
      { tool: 'terminal_write', companion: 'terminal_wait', reason: 'disallowed' },
    ]);
  });

  it('respects strict allowlist and never widens permission boundaries via companions', () => {
    const catalog = registeredCatalog();

    const resolution = resolveActiveToolSet({
      requestedTools: ['terminal_write', 'Read'],
      catalog,
      allowed: ['terminal_write', 'terminal_read'],
    });

    expect(resolution.activeTools).toEqual(['terminal_read', 'terminal_write']);
    expect(resolution.excludedRequested).toEqual(['Read']);
    expect(resolution.blockedCompanions).toEqual([
      { tool: 'terminal_write', companion: 'terminal_wait', reason: 'not_allowed' },
    ]);

    // Empty allowlist means unrestricted in Neo's runToolPolicy semantics.
    const unrestricted = resolveActiveToolSet({
      requestedTools: ['terminal_write'],
      catalog,
      allowed: [],
    });
    expect(unrestricted.activeTools).toEqual(['terminal_read', 'terminal_wait', 'terminal_write']);
  });

  it('does not pull companions of an excluded parent tool', () => {
    const catalog = registeredCatalog();

    const resolution = resolveActiveToolSet({
      requestedTools: ['terminal_write'],
      catalog,
      disallowed: ['terminal_write'],
    });

    expect(resolution.activeTools).toEqual([]);
    expect(resolution.addedCompanions).toEqual([]);
    expect(resolution.blockedCompanions).toEqual([]);
    expect(resolution.excludedRequested).toEqual(['terminal_write']);
  });

  it('distinguishes unavailable and missing_from_catalog companions', () => {
    const catalog = new Set(['Parent', 'GatedCompanion']);
    const companions = {
      Parent: ['GatedCompanion', 'GhostCompanion'],
    };

    const resolution = resolveActiveToolSet({
      requestedTools: ['Parent'],
      catalog,
      isAvailable: (name) => name !== 'GatedCompanion',
      companions,
    });

    expect(resolution.activeTools).toEqual(['Parent']);
    expect(resolution.blockedCompanions).toEqual([
      { tool: 'Parent', companion: 'GatedCompanion', reason: 'unavailable' },
      { tool: 'Parent', companion: 'GhostCompanion', reason: 'missing_from_catalog' },
    ]);
  });

  it('keeps alwaysActive tools in the active set and expands their companions', () => {
    const catalog = registeredCatalog();

    const resolution = resolveActiveToolSet({
      requestedTools: [],
      alwaysActive: ['ToolSearch', 'enter_plan_mode'],
      catalog,
    });

    expect(resolution.activeTools).toEqual(['ToolSearch', 'enter_plan_mode', 'exit_plan_mode']);
    expect(resolution.seedTools).toEqual(['ToolSearch', 'enter_plan_mode']);
    expect(resolution.addedCompanions).toEqual(['exit_plan_mode']);
  });

  it('deduplicates diamond blocked companions deterministically', () => {
    const catalog = new Set(['Left', 'Right', 'Shared']);
    const companions = {
      Left: ['Shared'],
      Right: ['Shared'],
    };

    const resolution = resolveActiveToolSet({
      requestedTools: ['Right', 'Left'],
      catalog,
      disallowed: ['Shared'],
      companions,
    });

    expect(resolution.blockedCompanions).toEqual([
      { tool: 'Left', companion: 'Shared', reason: 'disallowed' },
      { tool: 'Right', companion: 'Shared', reason: 'disallowed' },
    ]);
  });

  it('guarantees deterministic wire ordering across arbitrary input permutations (cache stability)', () => {
    const catalog = registeredCatalog();
    const orderA = ['spawn_agent', 'enter_plan_mode', 'Read', 'terminal_write', 'Bash'];
    const orderB = ['Bash', 'terminal_write', 'spawn_agent', 'Read', 'enter_plan_mode'];
    const orderC = ['Read', 'exit_plan_mode', 'Bash', 'enter_plan_mode', 'spawn_agent', 'terminal_write'];

    const resA = resolveActiveToolSet({ requestedTools: orderA, catalog });
    const resB = resolveActiveToolSet({ requestedTools: orderB, catalog });
    const resC = resolveActiveToolSet({ requestedTools: orderC, catalog });

    expect(resA.activeTools).toEqual(resB.activeTools);
    expect(resB.activeTools).toEqual(resC.activeTools);

    // Strictly sorted by UTF-16 code-unit order (locale-independent).
    const sorted = [...resA.activeTools].sort(cmpTool);
    expect(resA.activeTools).toEqual(sorted);
    expect(sortToolDefinitionsDeterministically([{ name: 'z' }, { name: 'a' }, { name: 'B' }]).map((d) => d.name)).toEqual(['B', 'a', 'z']);
  });

  it('supports projectActiveToolDefinitions with deterministic resolution output', () => {
    const catalog = new Set(['Read', 'terminal_write', 'terminal_read', 'terminal_wait', 'Write']);
    const expanded = resolveActiveToolSet({ requestedTools: ['terminal_write', 'Read'], catalog }).activeTools;
    expect(expanded).toEqual(['Read', 'terminal_read', 'terminal_wait', 'terminal_write']);

    const defs = [
      { name: 'Write', id: 1 },
      { name: 'terminal_wait', id: 2 },
      { name: 'Read', id: 3 },
      { name: 'terminal_read', id: 4 },
      { name: 'terminal_write', id: 5 },
      { name: 'Read', id: 99 }, // duplicate should keep first
    ];

    const projected = projectActiveToolDefinitions(defs, { activeTools: expanded });
    expect(projected).toEqual([
      { name: 'Read', id: 3 },
      { name: 'terminal_read', id: 4 },
      { name: 'terminal_wait', id: 2 },
      { name: 'terminal_write', id: 5 },
    ]);

    expect(sortToolDefinitionsDeterministically([{ name: 'b' }, { name: 'A' }, { name: 'a' }]))
      .toEqual([{ name: 'A' }, { name: 'a' }, { name: 'b' }]);
  });

  it('reports policy-blocked companions via resolveActiveToolSet', () => {
    const catalog = registeredCatalog();
    const resolution = resolveActiveToolSet({
      requestedTools: ['terminal_write', 'terminal_read'],
      catalog,
      disallowed: ['terminal_wait'],
    });

    expect(resolution.blockedCompanions).toEqual([
      { tool: 'terminal_write', companion: 'terminal_wait', reason: 'disallowed' },
    ]);
  });
});

describe('getLoadedDeferredToolDefinitions companion integration', () => {
  beforeEach(() => {
    resetProtocolRegistry();
    resetToolSearchService();
  });

  it('auto-expands required companions for loaded deferred tools in deterministic wire order', () => {
    const service = getToolSearchService();
    service.selectTool('terminal_write');
    service.selectTool('Task');

    const names = getLoadedDeferredToolDefinitions().map((definition) => definition.name);
    expect(names).toEqual([
      'Task',
      'task_output',
      'terminal_read',
      'terminal_wait',
      'terminal_write',
    ]);
  });

  it('keeps core tools out of deferred definitions and avoids duplicate emission', () => {
    const service = getToolSearchService();
    service.selectTool('tmeetRecordList');

    const names = getLoadedDeferredToolDefinitions().map((definition) => definition.name);
    expect(names).toEqual(['tmeetRecordList', 'tmeetRecordRead']);
    expect(new Set(names).size).toBe(names.length);
  });

  it('includes newly exposed companion schemas when measuring injection budgets', () => {
    const service = getToolSearchService();
    service.selectTool('terminal_open');

    const defaultSchemas = readDeferredToolInjectionSchemas(['terminal_open']).map((s) => s.name);
    expect(defaultSchemas).toEqual(['terminal_open']);

    const expandedSchemas = readDeferredToolInjectionSchemas(
      ['terminal_open'],
      undefined,
      undefined,
      { expandCompanions: true },
    ).map((s) => s.name).sort(cmpTool);
    expect(expandedSchemas).toEqual([
      'terminal_list',
      'terminal_open',
      'terminal_read',
      'terminal_wait',
      'terminal_write',
    ]);
  });

  it('uses strict active-set delta and honors suppressCompanionExpansion for wire parity', () => {
    const service = getToolSearchService();
    const openRes = service.selectTool('terminal_open');
    service.markBudgetApproved(openRes.insertedLoads ?? []);
    // terminal_read is already exposed as a companion of committed terminal_open.
    service.selectTool('terminal_read');
    const strictDelta = readDeferredToolInjectionSchemas(
      ['terminal_read'],
      undefined,
      undefined,
      { expandCompanions: true },
    );
    expect(strictDelta).toEqual([]);

    service.suppressCompanionExpansion(['terminal_open']);
    const names = getLoadedDeferredToolDefinitions().map((definition) => definition.name);
    expect(names).toEqual(['terminal_open', 'terminal_read']);
  });

  it('prevents concurrent unapproved bidirectional companions from masking each other in budget delta', () => {
    const service = getToolSearchService();
    // Both inserted before either passes budget validation (concurrent parallel ToolSearch).
    service.selectTool('tmeetRecordList');
    service.selectTool('tmeetRecordRead');

    const deltaForList = readDeferredToolInjectionSchemas(
      ['tmeetRecordList'],
      undefined,
      undefined,
      { expandCompanions: true },
    ).map((s) => s.name).sort(cmpTool);
    const deltaForRead = readDeferredToolInjectionSchemas(
      ['tmeetRecordRead'],
      undefined,
      undefined,
      { expandCompanions: true },
    ).map((s) => s.name).sort(cmpTool);

    expect(deltaForList).toEqual(['tmeetRecordList', 'tmeetRecordRead']);
    expect(deltaForRead).toEqual(['tmeetRecordList', 'tmeetRecordRead']);
  });
});
