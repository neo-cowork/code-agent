// ============================================================================
// ActiveToolSet & TOOL_COMPANIONS Invariant Engine
//
// Decouples the full registered tool catalog (ToolRegistry + MCP + plugins)
// from the per-turn wire-exposed active tool set sent to the model.
//
// Three hard invariants:
//   1. Companion closure — an active tool is never silently exposed without
//      the registered companion tools required to observe, wait on, finish,
//      or cancel the work it starts (applied transitively with cycle safety).
//   2. Policy fidelity — companion expansion NEVER bypasses disallowed lists,
//      strict allowlists, or availability gates; any blocked/missing companion
//      is reported explicitly in `blockedCompanions` instead of vanishing.
//   3. Cache-stable wire ordering — output arrays are deduplicated and sorted
//      in deterministic UTF-16 code-unit order (never insertion/locale order).
// ============================================================================

/**
 * Explicit, auditable directed dependency graph between Neo's registered
 * protocol tools (`parent -> required companions`).
 *
 * Every tool name listed here must exist in `registerMigratedTools()`.
 * Enforced by `tests/unit/tools/activeToolSet.test.ts`.
 */
export const TOOL_COMPANIONS: Readonly<Record<string, readonly string[]>> = {
  // Background shell execution: Bash starts background commands (`run_in_background=true`);
  // Process is Neo's unified facade for output/poll/log/kill (supersedes task_output/kill_shell
  // per N-L8-UNREACH19). Note: applies when resolving full tool sets including core tools;
  // deferred-only closure (`getLoadedDeferredToolDefinitions`) starts from non-core tools.
  Bash: ['Process'],
  // Shared interactive terminal lifecycle (terminal.schema.ts requires terminal_read or
  // terminal_wait after every terminal_write to observe actual terminal state).
  terminal_open: ['terminal_list', 'terminal_read', 'terminal_write', 'terminal_wait'],
  terminal_write: ['terminal_read', 'terminal_wait'],
  // Async / background sub-agent lifecycle: spawned work must be waitable, collectable,
  // and closable.
  Task: ['task_output'],
  spawn_agent: ['wait_agent', 'collect_agent', 'close_agent'],
  AgentSpawn: ['wait_agent', 'collect_agent', 'close_agent'],
  // Plan-mode pair: entering plan mode must keep exit_plan_mode reachable to submit/exit.
  enter_plan_mode: ['exit_plan_mode'],
  // Plan & session-task pairs (task_get/task_list remain intentionally behind TaskManager).
  plan_update: ['plan_read'],
  task_create: ['task_update'],
  // Meeting recording discovery <-> read handoff pairs (schemas pass record_file_id / token).
  tmeetRecordList: ['tmeetRecordRead'],
  tmeetRecordRead: ['tmeetRecordList'],
  feishuMinutesSearch: ['feishuMinutesRead'],
};

export type BlockedCompanionReason =
  | 'disallowed'
  | 'not_allowed'
  | 'unavailable'
  | 'missing_from_catalog';

export interface BlockedCompanion {
  /** Active parent tool whose companion could not be exposed. */
  readonly tool: string;
  /** Companion tool declared in TOOL_COMPANIONS. */
  readonly companion: string;
  /** Explicit reason the companion was excluded from the wire set. */
  readonly reason: BlockedCompanionReason;
}

export interface ActiveToolSetInput {
  /** Tools requested/activated for the current turn (e.g., core + loaded deferred). */
  readonly requestedTools: Iterable<string>;
  /** Full registered tool catalog available to this runtime/session. */
  readonly catalog: ReadonlySet<string>;
  /** Tools that must always remain exposed when present in `catalog`. */
  readonly alwaysActive?: Iterable<string>;
  /** Explicit deny/disallowed tool names (case-insensitive, deny always wins). */
  readonly disallowed?: Iterable<string>;
  /** Optional strict allowlist (case-insensitive). Empty/omitted = unrestricted. */
  readonly allowed?: Iterable<string>;
  /** Optional availability predicate (e.g., credential/route gating). */
  readonly isAvailable?: (toolName: string) => boolean;
  /** Override companion graph (defaults to TOOL_COMPANIONS). */
  readonly companions?: Readonly<Record<string, readonly string[]>>;
}

export interface ActiveToolSetResolution {
  /** Final wire-exposed tool names, deduplicated and sorted in deterministic order. */
  readonly activeTools: readonly string[];
  /** Seed tools (requested + alwaysActive) that survived catalog and policy filters. */
  readonly seedTools: readonly string[];
  /** Companion tools pulled in transitively beyond the surviving seed tools. */
  readonly addedCompanions: readonly string[];
  /** Companions blocked by policy, availability, or catalog absence. */
  readonly blockedCompanions: readonly BlockedCompanion[];
  /** Requested/alwaysActive tools excluded by catalog, policy, or availability filters. */
  readonly excludedRequested: readonly string[];
}

/**
 * Deterministic UTF-16 code-unit comparator (locale-independent).
 * Matches Neo's wire sorting in `inference.ts` and `toolDefinitions.ts` so
 * prompt-cache prefixes never drift across machines or locales.
 */
export function compareToolNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deduplicate and sort tool names deterministically for prompt-cache stability. */
export function sortToolNamesDeterministically(names: Iterable<string>): string[] {
  return Array.from(new Set(names)).sort(compareToolNames);
}

/** Sort tool definitions by name in deterministic code-unit order (non-mutating). */
export function sortToolDefinitionsDeterministically<T extends { name: string }>(
  definitions: readonly T[],
): T[] {
  return [...definitions].sort((a, b) => compareToolNames(a.name, b.name));
}

function normalizeLowerSet(names?: Iterable<string>): Set<string> | null {
  if (!names) return null;
  const set = new Set<string>();
  for (const name of names) {
    const normalized = name.trim().toLowerCase();
    if (normalized) set.add(normalized);
  }
  return set.size > 0 ? set : null;
}

function checkToolAdmission(
  name: string,
  catalog: ReadonlySet<string>,
  disallowed: ReadonlySet<string> | null,
  allowed: ReadonlySet<string> | null,
  isAvailable?: (toolName: string) => boolean,
): BlockedCompanionReason | null {
  if (!catalog.has(name)) return 'missing_from_catalog';
  const lower = name.toLowerCase();
  if (disallowed?.has(lower)) return 'disallowed';
  if (allowed && !allowed.has(lower)) return 'not_allowed';
  if (isAvailable && !isAvailable(name)) return 'unavailable';
  return null;
}

/**
 * Resolve a per-turn wire-exposed active tool set from the full catalog.
 *
 * - Seeds from `requestedTools` + `alwaysActive`, filtered by `catalog`,
 *   `disallowed`, `allowed`, and `isAvailable`.
 * - Runs BFS transitive companion closure over `companions` (cycle-safe).
 * - Never widens `disallowed`, `allowed`, or `isAvailable`; blocked/missing
 *   companions are explicitly recorded in `blockedCompanions`.
 * - Returns all lists deduplicated and sorted in deterministic byte order.
 */
export function resolveActiveToolSet(input: ActiveToolSetInput): ActiveToolSetResolution {
  const {
    requestedTools,
    catalog,
    alwaysActive,
    isAvailable,
    companions = TOOL_COMPANIONS,
  } = input;

  const disallowed = normalizeLowerSet(input.disallowed);
  const allowed = normalizeLowerSet(input.allowed);

  const seedSet = new Set<string>();
  const excludedSet = new Set<string>();
  const activeSet = new Set<string>();
  const addedSet = new Set<string>();
  const blockedMap = new Map<string, BlockedCompanion>();

  const considerSeed = (name: string): void => {
    if (seedSet.has(name) || excludedSet.has(name)) return;
    const reason = checkToolAdmission(name, catalog, disallowed, allowed, isAvailable);
    if (reason) {
      excludedSet.add(name);
      return;
    }
    seedSet.add(name);
    activeSet.add(name);
  };

  for (const name of requestedTools) considerSeed(name);
  if (alwaysActive) {
    for (const name of alwaysActive) considerSeed(name);
  }

  // BFS transitive closure over active tools only (if a parent was excluded,
  // its companions are NOT pulled in).
  const queue = Array.from(activeSet);
  for (let i = 0; i < queue.length; i += 1) {
    const parent = queue[i];
    if (parent === undefined) continue;
    const required = companions[parent];
    if (!required) continue;

    for (const companion of required) {
      if (activeSet.has(companion)) continue;
      const reason = checkToolAdmission(companion, catalog, disallowed, allowed, isAvailable);
      if (reason) {
        const key = `${parent}\0${companion}`;
        if (!blockedMap.has(key)) {
          blockedMap.set(key, { tool: parent, companion, reason });
        }
        continue;
      }
      activeSet.add(companion);
      addedSet.add(companion);
      queue.push(companion);
    }
  }

  const blockedCompanions = Array.from(blockedMap.values()).sort(
    (a, b) => compareToolNames(a.tool, b.tool) || compareToolNames(a.companion, b.companion),
  );

  return {
    activeTools: sortToolNamesDeterministically(activeSet),
    seedTools: sortToolNamesDeterministically(seedSet),
    addedCompanions: sortToolNamesDeterministically(addedSet),
    blockedCompanions,
    excludedRequested: sortToolNamesDeterministically(excludedSet),
  };
}

/**
 * Expand a set of active tool names with their transitive companions present in
 * `catalog`, returned in deterministic cache-stable order.
 */
export function expandActiveToolCompanions(
  activeToolNames: Iterable<string>,
  catalog: ReadonlySet<string>,
  companions: Readonly<Record<string, readonly string[]>> = TOOL_COMPANIONS,
): string[] {
  return [...resolveActiveToolSet({ requestedTools: activeToolNames, catalog, companions }).activeTools];
}

/**
 * Project full catalog tool definitions down to the resolved active wire set
 * in deterministic code-unit order.
 */
export function projectActiveToolDefinitions<T extends { name: string }>(
  catalogDefinitions: readonly T[],
  resolution: Pick<ActiveToolSetResolution, 'activeTools'>,
): T[] {
  const byName = new Map<string, T>();
  for (const definition of catalogDefinitions) {
    if (!byName.has(definition.name)) {
      byName.set(definition.name, definition);
    }
  }
  const projected: T[] = [];
  for (const name of sortToolNamesDeterministically(resolution.activeTools)) {
    const definition = byName.get(name);
    if (definition) projected.push(definition);
  }
  return projected;
}

/**
 * Audit an already-filtered active tool list (e.g., after run-policy narrowing)
 * to identify any active parent tool missing a companion and why.
 */
export function findBlockedCompanions(
  activeToolNames: Iterable<string>,
  catalog: ReadonlySet<string>,
  options?: {
    disallowed?: Iterable<string>;
    allowed?: Iterable<string>;
    isAvailable?: (toolName: string) => boolean;
    companions?: Readonly<Record<string, readonly string[]>>;
  },
): BlockedCompanion[] {
  const activeSet = new Set(activeToolNames);
  const disallowed = normalizeLowerSet(options?.disallowed);
  const allowed = normalizeLowerSet(options?.allowed);
  const companions = options?.companions ?? TOOL_COMPANIONS;
  const blockedMap = new Map<string, BlockedCompanion>();

  for (const parent of activeSet) {
    const required = companions[parent];
    if (!required) continue;
    for (const companion of required) {
      if (activeSet.has(companion)) continue;
      const reason = checkToolAdmission(companion, catalog, disallowed, allowed, options?.isAvailable)
        ?? 'not_allowed';
      const key = `${parent}\0${companion}`;
      if (!blockedMap.has(key)) {
        blockedMap.set(key, { tool: parent, companion, reason });
      }
    }
  }

  return Array.from(blockedMap.values()).sort(
    (a, b) => compareToolNames(a.tool, b.tool) || compareToolNames(a.companion, b.companion),
  );
}
