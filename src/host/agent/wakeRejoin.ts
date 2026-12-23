import type { Database } from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_PROACTIVITY } from '../../shared/constants';
import type { RunEnvelope } from '../../shared/contract/durableRun';
import type { SessionOrigin } from '../../shared/contract/session';
import type { Message } from '../../shared/contract';
import type { ToolApprovalPayload } from '../../shared/contract/pendingApproval';
import type { RoleWakeTrigger } from '../../shared/contract/roleAssets';
import { roleWakeAutomationId } from '../../shared/unattendedRunIdentity';
import { getAgentsMdDir } from '../config/configPaths';
import { parseLoopOwnerStamp, resolveLoopOwnerLiveness } from '../loop/loopOwnership';
import { createLogger } from '../services/infra/logger';
import { ProjectRepository } from '../services/core/repositories/ProjectRepository';
import { readProjectWorkspaceScope } from '../services/project/projectWorkspaceScope';
import { isLegacyBackgroundAuthorityScope, resolveBackgroundWorkspaceAuthority } from '../runtime/workspaceAuthority';
import { isNativeRecoveryDescriptor } from '../runtime/nativeRecoveryHost';
import { getRoleDir, isSafeRoleId } from '../services/roleAssets/roleAssetPaths';
import type { WakeRecoveryData } from '../services/roleAssets/roleWakeAutomation';
import { resolveToolAlias } from '../services/toolSearch/deferredTools';
import { getKnownToolNames } from '../tools/knownToolNames';
import { parseAgentMd } from './hybrid/agentMdLoader';
import { CORE_AGENTS, isCoreAgent } from './hybrid/coreAgents';
import { resolveTurnToolFace } from './runtime/turnToolFace';

export interface WakeRejoin {
  sessionId: string;
  roleId: string;
  trigger: RoleWakeTrigger;
  sourceMessageId: string;
  runId: string;
  workspacePath: string;
  recovery: WakeRecoveryData;
}

export function wakeIdentity(origin?: SessionOrigin | null) {
  const { kind, name, metadata } = origin ?? {};
  const { roleId, trigger } = metadata ?? {};
  if (kind !== 'cron' || name !== ROLE_PROACTIVITY.CADENCE_JOB_TAG
    || typeof roleId !== 'string' || !isSafeRoleId(roleId)
    || (trigger !== 'cadence' && trigger !== 'event')) return null;
  return { roleId, trigger: trigger as RoleWakeTrigger };
}

// The DB opens before the registry watcher. Read the same user definition on
// every pass, including the final check inside the claim transaction.
function permits(roleId: string, tool: string): boolean {
  const filename = roleId + '.md';
  const file = join(getAgentsMdDir().user, filename);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  const agent = stat?.isFile() ? parseAgentMd(readFileSync(file, 'utf8'), filename)
    : !stat && isCoreAgent(roleId) ? CORE_AGENTS[roleId] : undefined;
  const assets = lstatSync(getRoleDir(roleId), { throwIfNoEntry: false });
  if (agent?.id !== roleId || (assets && !assets.isDirectory()) || (!assets && !stat)) return false;
  return wakeAllowsTool(roleId, tool, agent.tools);
}

export function wakeAllowsTool(roleId: string, tool: string, tools?: readonly string[]): boolean {
  const face = resolveTurnToolFace({ roleId, wake: true, declaredToolNames: tools,
    baseToolNames: tools?.length ? undefined : [...getKnownToolNames(), 'mail_send'] });
  return !!face?.some(name => resolveToolAlias(name).toLowerCase() === resolveToolAlias(tool).toLowerCase());
}

// A later turn, or a wake parked solely on an environment issue, still uses
// ordinary recovery. A claimed write must stay fenced even after a second exit.
export function isWakeApprovalRun(db: Database | null, sessionId: string, runId: string): boolean {
  if (!db) return false;
  const row = db.prepare<[string], { origin: string }>('SELECT origin FROM sessions WHERE id = ?').get(sessionId);
  if (!row?.origin || !wakeIdentity(JSON.parse(row.origin) as SessionOrigin)) return false;
  return !!db.prepare(`SELECT 1 FROM session_automations WHERE id=? AND json_valid(config_json)
      AND json_extract(config_json,'$.wakeClaim.runId')=?
    UNION ALL SELECT 1 FROM pending_approvals WHERE kind='tool_approval'
      AND (status='pending' OR feedback LIKE 'Auto-rejected after restart:%')
      AND json_valid(payload_json) AND json_extract(payload_json,'$.nativeRunId')=?
      AND json_extract(payload_json,'$.sessionId')=? LIMIT 1`)
    .get(roleWakeAutomationId(sessionId), runId, runId, sessionId);
}

export function inspectWakeRejoin(db: Database, payload: ToolApprovalPayload, messages: Message[]): WakeRejoin | null {
  const { sessionId, nativeRunId: runId, toolCallId } = payload;
  if (!sessionId || !runId || !toolCallId || payload.argsRef?.sessionId !== sessionId
    || payload.argsRef.toolCallId !== toolCallId || payload.backgroundLane) return null;
  try {
    const row = db.prepare<[string, string], {
      origin: string; working_directory: string; config_json: string; state_json: string;
      run_id: string; engine_kind: string; status: string; envelope_json: string;
    }>(`SELECT s.origin,s.working_directory,a.config_json,r.run_id,r.engine_kind,r.status,r.envelope_json,
        (SELECT state_json FROM durable_run_checkpoints WHERE run_id=r.run_id AND checkpoint_seq=r.checkpoint_seq) AS state_json
      FROM sessions s JOIN session_automations a ON a.id=? AND a.result_session_id=s.id
      JOIN durable_runs r ON r.session_id=s.id AND r.parent_run_id IS NULL
      WHERE s.id=? AND s.is_deleted=0 AND s.read_only=0 AND a.type='role_wake' AND a.status='running'
      ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`).get(roleWakeAutomationId(sessionId), sessionId);
    if (row?.run_id !== runId || row.engine_kind !== 'native'
      || !['running','waiting','paused','recovering'].includes(row.status)) return null;
    const identity = wakeIdentity(JSON.parse(row.origin) as SessionOrigin);
    const config = JSON.parse(row.config_json) as {
      roleId: string; trigger: string; wakeClaim?: unknown; wakeRecovery: WakeRecoveryData;
    };
    const recovery: WakeRecoveryData = config.wakeRecovery;
    if (identity?.roleId !== config.roleId || identity.trigger !== config.trigger
      || !Number.isFinite(recovery?.startedAt) || config.wakeClaim
      || resolveLoopOwnerLiveness(parseLoopOwnerStamp(row.config_json)) !== 'dead') return null;
    const run = JSON.parse(row.envelope_json) as RunEnvelope;
    const state: unknown = JSON.parse(row.state_json);
    if (run.runId !== runId || run.status !== row.status || run.sessionId !== sessionId || run.parentRunId
      || run.engine?.kind !== 'native' || !run.owner || !isNativeRecoveryDescriptor(state)
      || state.isGoalRun || state.goalState || state.workspace.cwd !== row.working_directory
      || createHash('sha256').update(realpathSync(state.workspace.root)).digest('hex') !== state.workspace.fingerprint
      || realpathSync(state.workspace.cwd) !== state.workspace.cwd) return null;
    const scope = state.workspace.scope;
    if (scope) {
      // Maintenance runs before the singleton repositories are ready.
      const version = isLegacyBackgroundAuthorityScope(scope)
        ? resolveBackgroundWorkspaceAuthority({ workspace: scope.primaryRoot })?.version
        : readProjectWorkspaceScope(new ProjectRepository(db), scope.projectId)?.version;
      if (!version || version !== scope.version) return null;
    }
    if (messages.flatMap(m => m.toolCalls ?? []).filter(call => call.id === toolCallId).length !== 1) return null;
    const source = messages.findIndex(m => m.role === 'user' && m.id === state.sourceMessageId);
    if (source < 0 || messages.slice(source + 1).some(m => m.role === 'user')
      || !messages.slice(source + 1).some(m => m.role === 'assistant'
        && m.toolCalls?.some(call => call.id === toolCallId && call.name === payload.tool && !call.result))
      || !permits(identity.roleId, payload.tool)) return null;
    // Continuing settles the whole turn; another unanswered call (a second card) cannot be continued safely.
    const after = messages.slice(source + 1);
    const answered = new Set(after.flatMap(m => m.toolResults?.map(result => result.toolCallId) ?? []));
    if (after.some(m => m.role === 'assistant' && m.toolCalls?.some(call =>
      call.id !== toolCallId && !call.result && !answered.has(call.id)))) return null;
    return { ...identity, runId, sessionId, sourceMessageId: state.sourceMessageId,
      workspacePath: row.working_directory, recovery };
  } catch (error) {
    createLogger('WakeApproval').warn('Wake evidence unavailable', {
      runId, failure: error instanceof Error ? error.name : 'unknown',
    });
    return null;
  }
}
