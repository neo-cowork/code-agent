// ============================================================================
// Run-tier tool grant instruction scope (ADR-092)
// ============================================================================
// One user instruction ("Allow for this task") covers the root run and every
// background run spawned from it via SessionCommandCenter (including queued
// tasks). Scope key = `message:<userMessageId>`, falling back to `run:<runId>`
// for runs without a user-message origin (cron, heartbeat, recovery, foreground
// wake) — matching DenialRegistry.resolveGoalEntry. A run finalizing releases
// only itself; the scope's run-tier grants clear once zero member runs remain.

import type { Message } from '../../shared/contract';
import type { PermissionRequest, PermissionResponse } from '../../shared/contract/permission';
import type { AgentRunOptions } from '../research/types';
import { createLogger } from '../services/infra/logger';
import { clearToolRunGrants, registerToolGrantResetListener } from './toolGrantStore';

const logger = createLogger('RunGrantScope');

interface SessionScopeState {
  runToScope: Map<string, string>;
  scopeMembers: Map<string, Set<string>>;
}

const sessionScopes = new Map<string, SessionScopeState>();
/** Pending `allow_run` answers keyed by (sessionId, toolCallId, command) so ToolExecutor skips persistent exec-policy learning. */
const runScopedApprovalSuppression = new Map<string, number>();

registerToolGrantResetListener(() => {
  sessionScopes.clear();
  runScopedApprovalSuppression.clear();
});

function normalizeId(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function extractRunId(input: {
  runId?: string;
  turnOrigin?: ReadonlyArray<{ runId?: string }>;
}): string | undefined {
  const direct = normalizeId(input.runId);
  if (direct) return direct;
  for (const origin of input.turnOrigin ?? []) {
    const id = normalizeId(origin.runId);
    if (id) return id;
  }
  return undefined;
}

function getOrCreateSession(sessionId: string): SessionScopeState {
  let state = sessionScopes.get(sessionId);
  if (!state) {
    state = { runToScope: new Map(), scopeMembers: new Map() };
    sessionScopes.set(sessionId, state);
  }
  return state;
}

function bindRunToScope(sessionId: string, runId: string, scope: string): string {
  const state = getOrCreateSession(sessionId);
  const existing = state.runToScope.get(runId);
  if (existing) return existing;
  state.runToScope.set(runId, scope);
  let members = state.scopeMembers.get(scope);
  if (!members) {
    members = new Set();
    state.scopeMembers.set(scope, members);
  }
  members.add(runId);
  return scope;
}

/** Register a turn's run at orchestrator start. Never overwrites a scope already inherited at spawn. */
export function registerRunGrantScopeForTurn(input: {
  sessionId: string;
  runId: string;
  parentRunId?: string;
  messages: ReadonlyArray<Pick<Message, 'id' | 'role' | 'isMeta' | 'visibility'>>;
  options?: Pick<AgentRunOptions, 'resumeExistingDurableRun' | 'historyVisibility' | 'inputHistoryVisibility' | 'unattended'>;
  sessionOriginKind?: string;
}): string | undefined {
  const sessionId = normalizeId(input.sessionId);
  const runId = normalizeId(input.runId);
  if (!sessionId || !runId) return undefined;
  const existing = sessionScopes.get(sessionId)?.runToScope.get(runId);
  if (existing) return existing;
  const parentRunId = normalizeId(input.parentRunId);
  if (parentRunId) {
    const parentScope = sessionScopes.get(sessionId)?.runToScope.get(parentRunId)
      ?? bindRunToScope(sessionId, parentRunId, `run:${parentRunId}`);
    return bindRunToScope(sessionId, runId, parentScope);
  }
  const isNonUserOrigin = Boolean(
    input.options?.resumeExistingDurableRun
    || input.options?.historyVisibility === 'meta'
    || input.options?.inputHistoryVisibility === 'meta'
    || input.options?.unattended === true
    || input.sessionOriginKind === 'cron'
    || input.sessionOriginKind === 'heartbeat',
  );
  if (!isNonUserOrigin) {
    const lastUser = [...input.messages].reverse().find((message) => message.role === 'user');
    const userMessageId = lastUser && !lastUser.isMeta && lastUser.visibility !== 'rewound'
      ? normalizeId(lastUser.id)
      : undefined;
    if (userMessageId) {
      return bindRunToScope(sessionId, runId, `message:${userMessageId}`);
    }
  }
  return bindRunToScope(sessionId, runId, `run:${runId}`);
}

/** Register a background task at SessionCommandCenter.spawn admission so queued tasks hold the scope open. */
export function registerBackgroundRunGrantScope(
  sessionId: string,
  runId: string,
  parentRunId?: string,
  sourceMessageId?: string,
): string | undefined {
  const sid = normalizeId(sessionId);
  const rid = normalizeId(runId);
  if (!sid || !rid) return undefined;
  const existing = sessionScopes.get(sid)?.runToScope.get(rid);
  if (existing) return existing;
  const pid = normalizeId(parentRunId);
  const msgId = normalizeId(sourceMessageId);
  if (pid) {
    const parentScope = sessionScopes.get(sid)?.runToScope.get(pid)
      ?? bindRunToScope(sid, pid, msgId ? `message:${msgId}` : `run:${pid}`);
    return bindRunToScope(sid, rid, parentScope);
  }
  return bindRunToScope(sid, rid, msgId ? `message:${msgId}` : `run:${rid}`);
}

/** Resolve (and bind if not yet registered) the scope key for minting an allow_run grant. */
export function resolveOrBindRunGrantScopeForRequest(
  request: Pick<PermissionRequest, 'sessionId' | 'runId' | 'turnOrigin'>,
): string | undefined {
  const sessionId = normalizeId(request.sessionId);
  if (!sessionId) return undefined;
  const runId = extractRunId(request);
  if (!runId) return undefined;
  const existing = sessionScopes.get(sessionId)?.runToScope.get(runId);
  if (existing) return existing;
  return bindRunToScope(sessionId, runId, `run:${runId}`);
}

/** Read-only scope resolution for settling pending sibling cards on the same scope. */
export function resolveRunGrantScopeForRequest(
  request: Pick<PermissionRequest, 'sessionId' | 'runId' | 'turnOrigin'>,
): string | undefined {
  const sessionId = normalizeId(request.sessionId);
  if (!sessionId) return undefined;
  const runId = extractRunId(request);
  if (!runId) return undefined;
  return sessionScopes.get(sessionId)?.runToScope.get(runId) ?? `run:${runId}`;
}

/**
 * Read-only scope resolution for pre-ask matching.
 * Bound run scopes take priority over sourceMessageId so background runs inherit
 * their parent instruction's scope instead of their own synthetic delegation message.
 */
export function resolveRunGrantScopeForLookup(input: {
  sessionId?: string;
  sourceMessageId?: string;
  runId?: string;
  turnOrigin?: ReadonlyArray<{ runId?: string }>;
}): string | undefined {
  const sessionId = normalizeId(input.sessionId);
  if (!sessionId) return undefined;
  const runId = extractRunId(input);
  if (runId) {
    const bound = sessionScopes.get(sessionId)?.runToScope.get(runId);
    if (bound) return bound;
  }
  const msgId = normalizeId(input.sourceMessageId);
  if (msgId) return `message:${msgId}`;
  return runId ? `run:${runId}` : undefined;
}

/** Idempotently remove a run from its scope; clear the scope's grants when no member remains. */
export function releaseRunGrantScope(sessionId: string | undefined, runId: string | undefined): void {
  const sid = normalizeId(sessionId);
  const rid = normalizeId(runId);
  if (!sid || !rid) return;
  const state = sessionScopes.get(sid);
  const boundScope = state?.runToScope.get(rid);
  if (!boundScope || !state) {
    clearToolRunGrants(sid, `run:${rid}`);
    return;
  }
  state.runToScope.delete(rid);
  const members = state.scopeMembers.get(boundScope);
  members?.delete(rid);
  if (!members || members.size === 0) {
    state.scopeMembers.delete(boundScope);
    clearToolRunGrants(sid, boundScope);
  }
  if (state.runToScope.size === 0 && state.scopeMembers.size === 0) {
    sessionScopes.delete(sid);
  }
}

/** RunFinalizer entry: release this run, or fail-closed to session-wide clear when runId is missing. */
export function finalizeRunGrantScope(sessionId: string | undefined, runId: string | undefined): void {
  const sid = normalizeId(sessionId);
  if (!sid) return;
  const rid = normalizeId(runId);
  if (!rid) {
    logger.warn('RunFinalizer finalized without runId; clearing session-wide run tool grants fail-closed', {
      reason: 'missing_run_id_session_clear',
      sessionId: sid,
    });
    clearToolRunGrants(sid);
    return;
  }
  releaseRunGrantScope(sid, rid);
}

function suppressionKey(sessionId: string | undefined, command: string | undefined, toolCallId?: string): string | null {
  if (!command) return null;
  return JSON.stringify([normalizeId(sessionId) ?? '', normalizeId(toolCallId) ?? '', command]);
}

/** Record that a Bash approval was answered with `allow_run` (or settled via a run-tier sibling grant) so exec-policy does not persist it. */
export function noteRunScopedApproval(
  request: Pick<PermissionRequest, 'sessionId' | 'parentToolUseId' | 'details'>,
): void {
  const command = typeof request.details?.command === 'string' ? request.details.command : undefined;
  const key = suppressionKey(request.sessionId, command, request.parentToolUseId);
  if (!key) return;
  runScopedApprovalSuppression.set(key, (runScopedApprovalSuppression.get(key) ?? 0) + 1);
}

/** Consume the pending `allow_run` exec-policy suppression marker for a Bash tool call. */
export function consumeRunScopedApproval(
  sessionId: string | undefined,
  command: string | undefined,
  toolCallId?: string,
): boolean {
  const key = suppressionKey(sessionId, command, toolCallId);
  if (!key) return false;
  const count = runScopedApprovalSuppression.get(key);
  if (!count) return false;
  if (count <= 1) runScopedApprovalSuppression.delete(key);
  else runScopedApprovalSuppression.set(key, count - 1);
  return true;
}

interface SiblingSettleHost {
  settlePendingSiblingsCoveredByGrant?(answered: Pick<PermissionRequest, 'id' | 'sessionId'>): string[];
}

/** Notify peer orchestrators in the same session when a grant-minting response lands, settling covered sibling cards. */
export function settleCrossRunSiblingApprovals(input: {
  sessionId: string;
  answeredRequestId: string;
  response: PermissionResponse;
  source: SiblingSettleHost;
  primary?: SiblingSettleHost;
  backgrounds: Iterable<{ sessionId: string; orchestrator: SiblingSettleHost }>;
  backgroundPermissionOwners: Map<string, string>;
}): void {
  if (input.response !== 'allow_run' && input.response !== 'allow_24h' && input.response !== 'allow_session') return;
  const answered = { id: input.answeredRequestId, sessionId: input.sessionId };
  if (input.primary && input.primary !== input.source) {
    input.primary.settlePendingSiblingsCoveredByGrant?.(answered);
  }
  for (const bg of input.backgrounds) {
    if (bg.sessionId !== input.sessionId || bg.orchestrator === input.source) continue;
    for (const settledId of bg.orchestrator.settlePendingSiblingsCoveredByGrant?.(answered) ?? []) {
      input.backgroundPermissionOwners.delete(settledId);
    }
  }
}
