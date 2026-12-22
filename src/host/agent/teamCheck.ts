import { createHash } from 'node:crypto';
import { TEAM_CHECK_GRAPH_INVALID } from '../../shared/constants/teamCheck';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import { createLogger } from '../services/infra/logger';
import type { AgentTask, AgentTaskResult } from './parallelAgentCoordinatorTypes';
import { appendDependencyResultsToPrompt } from './parallelAgentDependencyPrompt';

const logger = createLogger('TeamCheck');

function revision(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function submitted(task: AgentTask, results: Map<string, AgentTaskResult>) {
  const step = task.check;
  if (step?.kind !== 'review' || step.authorId === task.id) throw new Error('INVALID_TEAM_REVIEW');
  const author = results.get(step.authorId);
  if (!author?.success || !author.output.trim()) throw new Error('TEAM_SUBMISSION_MISSING');
  return { author, binding: {
    authorId: author.taskId, reviewerId: task.id, source: step.source,
    artifact: 'team-output:' + author.taskId, revision: revision(author.output),
  } };
}

// No summaries, previews, or model-selected filenames participate in delivery.
function assemble(task: AgentTask, results: Map<string, AgentTaskResult>) {
  if (!task.dependsOn?.length) throw new Error('TEAM_CHECK_MISSING');
  return task.dependsOn.map(id => {
    const review = results.get(id);
    const check = review?.receipt;
    const author = check && results.get(check.authorId);
    if (!review?.success || !check?.passed || !check.evidence.trim() || check.reviewerId !== id
      || id === check.authorId || !author?.success || revision(author.output) !== check.revision) {
      throw new Error('TEAM_CHECK_MISSING');
    }
    return author.output;
  }).join('\n\n');
}

export function checkPrompt(task: AgentTask, results: Map<string, AgentTaskResult>) {
  if (task.check?.kind === 'review') {
    const { author, binding } = submitted(task, results);
    return appendDependencyResultsToPrompt(task.task + '\nCheck source attribution. Return only JSON echoing these fields: '
      + JSON.stringify(binding) + '. Add passed (boolean) and evidence (exact quote including the source if passed, otherwise explain the omission).',
    [author]);
  }
  if (task.check?.kind === 'lead') {
    const output = assemble(task, results);
    return appendDependencyResultsToPrompt(task.task + '\nTo publish this exact brief unchanged, reply only with: '
      + revision(output), [{ taskId: task.id, role: 'brief', output }]);
  }
  return task.task;
}

function reject(result: AgentTaskResult, error: string) {
  result.success = false;
  result.error = error;
}

export function checkResult(task: AgentTask, result: AgentTaskResult, results: Map<string, AgentTaskResult>) {
  if (!task.check) return;
  delete result.receipt;
  if (task.previous) {
    const previous = task.previous;
    result.cost = (result.cost ?? 0) + (previous.cost ?? 0);
    result.iterations += previous.iterations;
    result.tokensUsed = (result.tokensUsed ?? 0) + (previous.tokensUsed ?? 0);
    result.duration += previous.duration;
    if (result.toolCallCount !== undefined && previous.toolCallCount !== undefined) result.toolCallCount += previous.toolCallCount;
  }
  if (result.cancelled) return;
  if (result.failureCode === AgentFailureCode.BudgetExhausted
    || (result.cost ?? 0) >= (task.maxBudget ?? Infinity) + (task.previous?.cost ?? 0)) {
    return reject(result, 'TEAM_CHECK_BUDGET');
  }
  if (!result.success) return;
  if (task.check.kind === 'author') {
    if (!result.output.trim() || task.previous?.output === result.output) reject(result, 'TEAM_SUBMISSION_MISSING');
    return;
  }
  const reply = result.output.trim();
  result.output = '';
  if (task.check.kind === 'lead') {
    const text = assemble(task, results);
    if (reply !== revision(text)) return reject(result, 'TEAM_LEAD_OUTPUT_MISSING');
    result.output = text;
    return;
  }
  const { binding, author } = submitted(task, results);
  let answer: NonNullable<AgentTaskResult['receipt']>;
  // Never log the reply itself: it quotes the submission.
  const unusable = (stage: 'parse' | 'binding') => {
    logger.warn('Reviewer reply is not a usable receipt', { taskId: task.id, stage, replyLength: reply.length });
    reject(result, 'TEAM_CHECK_MISSING');
  };
  try { answer = JSON.parse(reply) as typeof answer; } catch { return unusable('parse'); }
  if (answer?.authorId !== binding.authorId || answer.reviewerId !== binding.reviewerId
    || answer.artifact !== binding.artifact || answer.source !== binding.source
    || answer.revision !== binding.revision
    || typeof answer.passed !== 'boolean' || typeof answer.evidence !== 'string' || !answer.evidence.trim()
    || (answer.passed && (!answer.evidence.includes(binding.source) || !author.output.includes(answer.evidence)))) {
    return unusable('binding');
  }
  result.receipt = { ...binding, passed: answer.passed, evidence: answer.evidence };
  if (!answer.passed) reject(result, task.previous ? 'TEAM_CHECK_ROUNDS' : 'TEAM_CHECK_RETURN');
}

export function validateCheckedGraph(tasks: AgentTask[]) {
  if (!tasks.some(t => t.check)) return;
  const authors = tasks.filter(t => t.check?.kind === 'author');
  const reviewers = tasks.filter(t => t.check?.kind === 'review');
  const leads = tasks.filter(t => t.check?.kind === 'lead');
  const lead = leads[0];
  if (!authors.length || authors.length !== reviewers.length || leads.length !== 1
    || tasks.length !== authors.length * 2 + 1 || lead.dependsOn?.length !== reviewers.length
    || tasks.some(t => (t.engine && t.engine !== 'native') || !t.maxBudget
      || t.tools.some(tool => t.check?.kind !== 'author' || tool !== 'Read'))
    || authors.some(a => a.dependsOn?.length || a.waitFor
      || reviewers.filter(r => r.check?.kind === 'review' && r.check.authorId === a.id
        && r.role !== a.role && r.check.source === (a.check?.kind === 'author' && a.check.source)).length !== 1)
    || reviewers.some(r => !lead.dependsOn?.includes(r.id) || r.waitFor !== 'handoff'
      || r.dependsOn?.length !== 1 || r.check?.kind !== 'review' || r.dependsOn[0] !== r.check.authorId)) {
    throw new Error(TEAM_CHECK_GRAPH_INVALID);
  }
}

export async function correctOnce(
  review: AgentTaskResult,
  controller: import('./agentTeamDurableTypes').AgentTeamDurableController,
  results: Map<string, AgentTaskResult>,
  execute: (task: AgentTask) => Promise<AgentTaskResult>,
) {
  if (!controller.prepareCorrection || !review.receipt) throw new Error('INVALID_TEAM_RETURN');
  const [author, reviewer] = await controller.prepareCorrection(review.taskId);
  if (!author.previous) throw new Error('INVALID_TEAM_RETURN');
  results.delete(author.id);
  results.delete(reviewer.id);
  const updated = await execute({ ...author, task: appendDependencyResultsToPrompt(
    author.task + '\nRevise your submission once to address the review.',
    [{ ...review, output: review.receipt.evidence }, author.previous],
  ) });
  if (!updated.success) {
    // There is nothing new to check. Close the reviewer too, or its checkpoint stays prepared
    // and its end is never reported. The first receipt remains on the previous round.
    const unchecked: AgentTaskResult = {
      ...review, receipt: undefined, error: updated.error,
      cancelled: updated.cancelled, blocked: !updated.cancelled, failureCode: updated.failureCode,
    };
    await controller.markNodeTerminal(reviewer, unchecked);
    results.set(reviewer.id, unchecked);
    return unchecked;
  }
  return execute(reviewer);
}

export function checkedOutcome(tasks: AgentTask[], results: AgentTaskResult[], stopped: boolean) {
  const byId = new Map(results.map(r => [r.taskId, r]));
  const checks = tasks.flatMap(t => {
    if (t.check?.kind !== 'review') return [];
    const review = byId.get(t.id);
    const author = byId.get(t.check.authorId);
    const passed = !!review?.success && !!review.receipt?.passed && !!author?.success
      && review.receipt.revision === revision(author.output);
    return [{ name: t.check.source, passed, score: Number(passed), message: passed ? 'accepted' : 'pending' }];
  });
  const lead = tasks.find(t => t.check?.kind === 'lead');
  const output = lead && byId.get(lead.id)?.output;
  const complete = !stopped && lead && output && byId.get(lead.id)?.success && checks.every(c => c.passed)
    && output === assemble(lead, byId);
  const reason = stopped ? 'stopped' : results.some(r => r.error === 'TEAM_CHECK_BUDGET') ? 'budget'
    : results.some(r => r.error === 'TEAM_CHECK_ROUNDS') ? 'rounds'
      : checks.some(c => !c.passed) ? 'partial' : 'lead';
  return {
    output: complete ? output : undefined,
    reason: complete ? 'ready' : reason,
    checks,
    drafts: tasks.flatMap(t => {
      if (t.check?.kind !== 'author') return [];
      const latest = byId.get(t.id);
      // Retain the last submitted draft for the user only. It cannot satisfy a new check.
      const text = latest?.success ? latest.output : t.previous?.output || latest?.output;
      return text ? [text] : [];
    }),
  };
}
