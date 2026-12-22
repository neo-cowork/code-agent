import { teamProgress } from '../../../agent/teamProgress';
import type Database from 'better-sqlite3';
import { createScopedSwarmMessageId, getSwarmRunScopeKey, type SwarmRunScope } from '../../../../shared/contract/swarm';
import type { TeamMemberModel, TeamPost, TeamRecordPage, TeamRecordQuery } from '../../../../shared/contract/teamRecord';
import type { RunEnvelope } from '../../../../shared/contract/durableRun';
import { isAgentTeamCheckpointState, type AgentTeamCheckpointState, type TeamHandoff } from '../../../agent/agentTeamDurableTypes';
import type { CheckpointCommit } from '../../../runtime/durableRunStores';
import { runWithSqliteBusyRetry } from '../database/sqliteBusyRetry';

function key(scope: SwarmRunScope): string {
  if (![scope?.sessionId, scope?.runId, scope?.treeId].every(id => typeof id === 'string' && id.length)) {
    throw new Error('INVALID_TEAM_SCOPE');
  }
  return getSwarmRunScopeKey(scope);
}

function decode(row: { body: string }): TeamPost {
  return JSON.parse(row.body) as TeamPost;
}

function eventKey(...parts: string[]): string {
  return JSON.stringify(parts);
}

export class TeamRecordRepository {
  constructor(private readonly db: Database.Database) {}

  /** Only called inside the fenced checkpoint transaction. Never backfill from old snapshots. */
  project(envelope: RunEnvelope, input: CheckpointCommit): void {
    const { state, checkpointSeq, createdAt } = input.checkpoint;
    if (!isAgentTeamCheckpointState(state)) {
      if (input.teamHandoffs?.length) throw new Error('INVALID_TEAM_CHECKPOINT');
      return;
    }
    const scope = key(state.scope);
    if (!this.db.inTransaction || envelope.engine.kind !== 'agent_team'
      || envelope.runId !== state.scope.runId || envelope.sessionId !== state.scope.sessionId
      || envelope.engine.treeId !== state.scope.treeId || state.treeId !== state.scope.treeId) {
      throw new Error('TEAM_SCOPE_MISMATCH');
    }
    // A pre-upgrade run can continue, but its missing prefix must remain visible forever.
    this.db.prepare(`INSERT INTO team_records(scope, run_id, missing_prefix, last_seq)
      VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) FROM team_handoffs WHERE scope=?))
      ON CONFLICT(scope) DO NOTHING`).run(scope, envelope.runId, checkpointSeq === 1 ? 0 : 1, scope);
    for (const handoff of input.teamHandoffs ?? []) {
      this.append(scope, state, handoff, createdAt);
    }
  }

  private find(scope: string, event: string): TeamPost | undefined {
    const row = this.db.prepare('SELECT body FROM team_handoffs JOIN team_posts USING(scope,seq) WHERE scope=? AND event_key=?')
      .get(scope, event) as { body: string } | undefined;
    return row && decode(row);
  }

  private append(scope: string, state: AgentTeamCheckpointState, command: TeamHandoff, recordedAt: number): void {
    if (command.kind === 'revise') {
      for (const taskId of command.audience) {
        this.append(scope, state, { kind: 'assign', taskId, revision: command.revision }, recordedAt);
      }
      return;
    }
    if (command.kind === 'checked') {
      const reviewer = state.taskGraph.find(n => n.id === command.reviewerId);
      const receipt = reviewer?.result?.reviews?.find(r => r.authorId === command.taskId) ?? reviewer?.result?.receipt;
      const author = state.taskGraph.find(n => n.id === command.taskId);
      const source = this.find(scope, eventKey('submit', command.taskId, ...(command.round === 2 ? ['correction'] : [])));
      if (!receipt || !source || source.version !== author?.resultRef || receipt.authorId !== command.taskId
        || receipt.reviewerId !== command.reviewerId || receipt.authorId === receipt.reviewerId) throw new Error('INVALID_TEAM_REVIEW');
      this.append(scope, state, { kind: receipt.passed ? 'accept' : 'return', reviewerId: command.reviewerId,
        submissionId: source.postId }, recordedAt);
      return;
    }
    const { kind } = command;
    const suffix = 'correction' in command && command.correction ? ['correction'] : [];
    const revision = 'revision' in command ? command.revision : undefined;
    let taskId: string;
    let memberId: string | undefined;
    let version: string | undefined;
    let audience: string[];
    const originalPostIds: string[] = [];
    if ('submissionId' in command) {
      const row = this.db.prepare('SELECT body FROM team_posts WHERE scope=? AND post_id=?')
        .get(scope, command.submissionId) as { body: string } | undefined;
      const submission = row && decode(row);
      const reviewer = state.taskGraph.find(node => node.id === command.reviewerId);
      if ((kind !== 'return' && kind !== 'accept') || submission?.kind !== 'submit'
        || !reviewer || reviewer.id === submission.taskId
        || (reviewer.definition?.check && (state.completedNodeResultRefs[submission.taskId] !== submission.version
          || (reviewer.result?.reviews?.find(r => r.authorId === submission.taskId) ?? reviewer.result?.receipt)?.passed !== (kind === 'accept')))
        || !submission.audience.includes(reviewer.id)
        || !this.find(scope, eventKey('assign', reviewer.id))) throw new Error('INVALID_TEAM_REVIEW');
      taskId = submission.taskId;
      version = submission.version;
      memberId = reviewer.id;
      audience = [taskId];
      originalPostIds.push(submission.postId);
    } else {
      taskId = command.taskId;
      const task = state.taskGraph.find(node => node.id === taskId);
      if (!task) throw new Error('UNKNOWN_TEAM_TASK');
      const dependents = state.taskGraph.filter(node => node.dependsOn.includes(taskId)).map(node => node.id);
      if (kind === 'assign') {
        audience = [taskId];
        for (const dependency of new Set(task.dependsOn)) {
          const corrected = state.taskGraph.find(n => n.id === dependency)?.definition?.previous;
          const source = this.find(scope, eventKey('submit', dependency, ...(corrected ? ['correction'] : [])));
          if (source) originalPostIds.push(source.postId);
          // A shared reviewer already consumed the other author's unchanged
          // submission. Require that exact handoff and its first-round decision.
          if (suffix.length && !corrected && task.definition?.division && task.definition.check?.kind === 'review'
            && source?.version && source.version === state.completedNodeResultRefs[dependency]
            && task.definition.previous?.reviews?.some(r => r.passed && r.authorId === dependency && r.reviewerId === taskId)
            && this.find(scope, eventKey('assign', taskId))?.originalPostIds.includes(source.postId)) continue;
          if (!revision && task.definition?.waitFor === 'handoff'
            && (!source || !this.acknowledge(state.scope, taskId, source.postId))) {
            throw new Error('TEAM_HANDOFF_UNAVAILABLE');
          }
        }
      } else {
        const assignment = this.find(scope, eventKey('assign', taskId, ...suffix));
        if (assignment) originalPostIds.push(assignment.postId);
        if (kind === 'submit') {
          if (task.status !== 'completed' || !task.resultRef) throw new Error('INVALID_TEAM_RESULT');
          memberId = task.id;
          version = task.resultRef;
          audience = dependents;
        } else if (kind === 'block' || kind === 'cancel') {
          audience = [taskId];
        } else {
          throw new Error('INVALID_TEAM_HANDOFF');
        }
      }
    }
    const identity = 'submissionId' in command
      ? eventKey(kind, command.submissionId, command.reviewerId)
      : revision ? eventKey(kind, taskId, String(revision)) : eventKey(kind, taskId, ...suffix);
    // The receipt lives for the run, even if a post and its delivery rows have been lost.
    if (this.db.prepare('SELECT 1 FROM team_handoffs WHERE scope=? AND event_key=?').get(scope, identity)) return;
    const counter = this.db.prepare('UPDATE team_records SET last_seq=last_seq+1 WHERE scope=? RETURNING last_seq')
      .get(scope) as { last_seq: number } | undefined;
    if (!counter) throw new Error('TEAM_RECORD_MISSING');
    const seq = counter.last_seq;
    const post: TeamPost = {
      seq, postId: createScopedSwarmMessageId(state.scope, 'public-' + seq),
      kind, revision, taskId, goalId: state.parentRunId, workstreamId: state.teamId,
      memberId, version, audience, originalPostIds, recordedAt,
    };
    this.db.prepare('INSERT INTO team_handoffs(run_id, scope, seq, event_key) VALUES (?,?,?,?)')
      .run(state.scope.runId, scope, seq, identity);
    this.db.prepare('INSERT INTO team_posts(scope, seq, post_id, body) VALUES (?,?,?,?)')
      .run(scope, seq, post.postId, JSON.stringify(post));
    const deliver = this.db.prepare('INSERT INTO team_deliveries(scope, seq, member_id) VALUES (?,?,?)');
    for (const recipient of audience) deliver.run(scope, seq, recipient);
  }

  read(query: TeamRecordQuery): TeamRecordPage {
    const scope = key(query);
    const { after = 0, limit = 50, memberId } = query;
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200
      || (memberId !== undefined && (typeof memberId !== 'string' || !memberId))) throw new Error('INVALID_TEAM_PAGE');
    return this.db.transaction(() => {
      const head = this.db.prepare(`SELECT last_seq, missing_prefix, count(p.seq) AS total FROM team_records r
        LEFT JOIN team_posts p ON p.scope=r.scope WHERE r.scope=? GROUP BY r.scope`)
        .get(scope) as { last_seq: number; missing_prefix: number; total: number } | undefined;
      const through = head?.last_seq ?? (this.db.prepare(
        'SELECT COALESCE(MAX(seq), 0) AS issued FROM team_handoffs WHERE scope=?',
      ).get(scope) as { issued: number }).issued;
      const rows = this.db.prepare(`SELECT body FROM team_posts p WHERE scope=? AND seq>?
        AND (? IS NULL OR json_extract(body,'$.memberId')=? OR EXISTS (
          SELECT 1 FROM team_deliveries d WHERE d.scope=p.scope AND d.seq=p.seq AND d.member_id=?))
        ORDER BY seq LIMIT ?`).all(scope, after, memberId ?? null, memberId ?? null, memberId ?? null, limit + 1) as { body: string }[];
      const hasMore = rows.length > limit;
      const posts = rows.slice(0, limit).map(decode);
      const row = head && this.db.prepare(`SELECT c.state_json, r.status FROM durable_run_checkpoints c
        JOIN durable_runs r USING(run_id) WHERE c.run_id=? ORDER BY c.checkpoint_seq DESC LIMIT 1`).get(query.runId) as { state_json: string; status: string } | undefined;
      const state: unknown = row && JSON.parse(row.state_json);
      const progress = isAgentTeamCheckpointState(state) && key(state.scope) === scope && state.revisions
        ? teamProgress(state, memberId) : {};
      if (row && row.status !== 'running') {
        delete progress.stall;
        delete progress.stallBlockers;
        if (progress.waiting === 'input') delete progress.waiting;
      }
      return { ...progress, posts, through, hasMore, nextAfter: hasMore ? posts[posts.length - 1].seq : through,
        incomplete: head?.missing_prefix !== 0 || head.total !== through || after > through,
        models: this.models(scope, query.runId) };
    })();
  }

  /**
   * Subagents strip adaptive routing and never fall back to another model, so a dispatched
   * node runs on the model its checkpoint names. The assign receipt marks the dispatch.
   */
  private models(scope: string, runId: string): TeamMemberModel[] {
    const row = this.db.prepare('SELECT state_json FROM durable_run_checkpoints WHERE run_id=? ORDER BY checkpoint_seq DESC LIMIT 1')
      .get(runId) as { state_json: string } | undefined;
    const state: unknown = row && JSON.parse(row.state_json);
    if (!isAgentTeamCheckpointState(state) || !state.scope || getSwarmRunScopeKey(state.scope) !== scope) return [];
    const dispatched = this.db.prepare('SELECT 1 FROM team_handoffs WHERE scope=? AND event_key=?');
    return state.taskGraph.flatMap(({ id, model }) => typeof model?.provider === 'string' && model.provider
      && typeof model.model === 'string' && model.model && dispatched.get(scope, eventKey('assign', id))
      ? [{ memberId: id, provider: model.provider, model: model.model }] : []);
  }

  pending(scope: SwarmRunScope, memberId: string): TeamPost[] {
    const rows = this.db.prepare(`SELECT body FROM team_deliveries JOIN team_posts USING(scope,seq)
      WHERE scope=? AND member_id=? AND consumed=0 ORDER BY seq LIMIT 100`)
      .all(key(scope), memberId) as { body: string }[];
    return rows.map(decode);
  }

  acknowledge(scope: SwarmRunScope, memberId: string, postId: string): boolean {
    const id = key(scope);
    return runWithSqliteBusyRetry(() => this.db.prepare(`UPDATE team_deliveries SET consumed=1
      WHERE scope=? AND member_id=? AND consumed=0 AND seq=(
        SELECT seq FROM team_posts WHERE scope=? AND post_id=?)`).run(id, memberId, id, postId).changes === 1);
  }
}
