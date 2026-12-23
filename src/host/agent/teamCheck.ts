import { createHash } from 'node:crypto';
import { TEAM_CHECK_GRAPH_INVALID } from '../../shared/constants/teamCheck';
import { AgentFailureCode } from '../../shared/contract/agentFailure';
import { createLogger } from '../services/infra/logger';
import type { AgentTask, AgentTaskResult } from './parallelAgentCoordinatorTypes';
import { appendDependencyResultsToPrompt } from './parallelAgentDependencyPrompt';
import { publishedFindings, visibleRole } from './teamSubmission';

const logger = createLogger('TeamCheck');

function revision(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

type Review = Extract<NonNullable<AgentTask['check']>, { kind: 'review' }>;

function targets(step: Review) {
  return [step, ...(step.additional ?? [])];
}

const named = (result: AgentTaskResult) => ({ ...result, role: visibleRole(result.role) });

function submitted(task: AgentTask, results: Map<string, AgentTaskResult>) {
  if (task.check?.kind !== 'review') throw new Error('INVALID_TEAM_REVIEW');
  return targets(task.check).map(step => {
    if (step.authorId === task.id) throw new Error('INVALID_TEAM_REVIEW');
    const author = results.get(step.authorId);
    if (!author?.success || !author.output.trim()) throw new Error('TEAM_SUBMISSION_MISSING');
    return { author, binding: {
      authorId: author.taskId, reviewerId: task.id, source: step.source,
      artifact: 'team-output:' + author.taskId, revision: revision(author.output),
    } };
  });
}

// No summaries, previews, or model-selected filenames participate in delivery.
function assemble(task: AgentTask, results: Map<string, AgentTaskResult>) {
  if (!task.dependsOn?.length) throw new Error('TEAM_CHECK_MISSING');
  return task.dependsOn.flatMap(id => {
    const review = results.get(id);
    if (!review?.receipt) throw new Error('TEAM_CHECK_MISSING');
    return (review.reviews ?? [review.receipt]).map(check => {
      const author = check && results.get(check.authorId);
      if (!review?.success || !check?.passed || !check.evidence.trim() || check.reviewerId !== id
        || id === check.authorId || !author?.success || revision(author.output) !== check.revision) {
        throw new Error('TEAM_CHECK_MISSING');
      }
      return author.output;
    });
  }).join('\n\n');
}

export function checkPrompt(task: AgentTask, results: Map<string, AgentTaskResult>) {
  if (task.check?.kind === 'review') {
    const entries = submitted(task, results);
    if (entries.length > 1) return appendDependencyResultsToPrompt(task.task +
      '\nReturn only a JSON array in this order echoing these bindings: ' + JSON.stringify(entries.map(e => e.binding))
      + '. For each add passed (boolean) and evidence (exact quote including its source if passed, otherwise explain the omission).',
    entries.map(e => named(e.author)));
    const [{ author, binding }] = entries;
    return appendDependencyResultsToPrompt(task.task + '\nCheck source attribution. Return only JSON echoing these fields: '
      + JSON.stringify(binding) + '. Add passed (boolean) and evidence (exact quote including the source if passed, otherwise explain the omission).',
    [named(author)]);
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
  delete result.reviews;
  // Before anything reads or stores it, including the drafts kept from a member that failed.
  if (task.division && task.check.kind === 'author') {
    const sent = result.output;
    result.output = publishedFindings(sent, task.check.source, task.check.hidden ?? []);
    if (result.output !== sent) logger.info('Kept only the findings of a submission', { taskId: task.id, sent: sent.length, kept: result.output.length });
  }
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
  const entries = submitted(task, results);
  const unusable = (stage: 'parse' | 'binding') => {
    logger.warn('Reviewer reply is not a usable receipt', { taskId: task.id, stage, replyLength: reply.length });
    reject(result, 'TEAM_CHECK_MISSING');
  };
  let parsed: unknown;
  try { parsed = JSON.parse(reply); } catch { return unusable('parse'); }
  const answers = entries.length === 1 ? [parsed] : parsed;
  if (!Array.isArray(answers) || answers.length !== entries.length) return unusable('binding');
  const receipts = [];
  for (const [i, { binding, author }] of entries.entries()) {
    const answer = answers[i] as Partial<NonNullable<AgentTaskResult['receipt']>> | null;
    if (answer?.authorId !== binding.authorId || answer.reviewerId !== binding.reviewerId
      || answer.artifact !== binding.artifact || answer.source !== binding.source
      || answer.revision !== binding.revision
      || typeof answer.passed !== 'boolean' || typeof answer.evidence !== 'string' || !answer.evidence.trim()
      || (answer.passed && (!answer.evidence.includes(binding.source) || !author.output.includes(answer.evidence)))) {
      return unusable('binding');
    }
    receipts.push({ ...binding, passed: answer.passed, evidence: answer.evidence });
  }
  if (entries.length > 1) result.reviews = receipts;
  result.receipt = receipts.find(r => !r.passed) ?? receipts[0];
  if (!result.receipt.passed) reject(result, task.previous ? 'TEAM_CHECK_ROUNDS' : 'TEAM_CHECK_RETURN');
}

export function validateCheckedGraph(tasks: AgentTask[]) {
  if (!tasks.some(t => t.check)) return;
  const authors = tasks.filter(t => t.check?.kind === 'author');
  const reviewers = tasks.filter(t => t.check?.kind === 'review');
  const leads = tasks.filter(t => t.check?.kind === 'lead');
  const lead = leads[0];
  if (!authors.length || authors.length !== reviewers.reduce((n, r) => n + (r.dependsOn?.length ?? 0), 0) || leads.length !== 1
    || tasks.length !== authors.length + reviewers.length + 1 || lead.dependsOn?.length !== reviewers.length
    || tasks.some(t => (t.engine && t.engine !== 'native') || !Number.isFinite(t.maxBudget) || !t.maxBudget || t.maxBudget < 0
      || t.tools.some(tool => t.check?.kind !== 'author' || tool !== 'Read'))
    || authors.some(a => a.dependsOn?.length || a.waitFor
      || reviewers.filter(r => r.check?.kind === 'review' && r.role !== a.role
        && targets(r.check).some(entry => entry.authorId === a.id && entry.source === (a.check?.kind === 'author' && a.check.source))).length !== 1)
    || reviewers.some(r => !lead.dependsOn?.includes(r.id) || r.waitFor !== 'handoff'
      || r.check?.kind !== 'review' || r.dependsOn?.length !== targets(r.check).length
      || targets(r.check).some((entry, i) => r.dependsOn?.[i] !== entry.authorId))) {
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
  const authors = await controller.prepareCorrection(review.taskId);
  const reviewer = authors.pop();
  if (reviewer?.id !== review.taskId || !authors.length) throw new Error('INVALID_TEAM_RETURN');
  results.delete(reviewer.id);
  let failed: AgentTaskResult | undefined;
  for (const author of authors) {
    const receipt = (review.reviews ?? [review.receipt]).find(r => r.authorId === author.id && !r.passed);
    if (!author.previous || !receipt) throw new Error('INVALID_TEAM_RETURN');
    results.delete(author.id);
    const updated = await execute({ ...author, task: appendDependencyResultsToPrompt(
      author.task + '\nWrite the section again so that the note below no longer applies. The reader has seen neither the note nor the earlier text, so mention neither.',
      [{ taskId: 'note', role: 'note', output: receipt.evidence },
        { taskId: 'earlier-text', role: 'earlier-text', output: author.previous.output }],
    ) });
    if (!updated.success) failed = updated;
  }
  if (failed) {
    const unchecked: AgentTaskResult = {
      ...review, receipt: undefined, reviews: undefined, error: failed.error,
      cancelled: failed.cancelled, blocked: !failed.cancelled, failureCode: failed.failureCode,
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
    return targets(t.check).map(({ authorId, source }) => {
      const author = byId.get(authorId);
      const receipt = review?.reviews?.find(r => r.authorId === authorId) ?? review?.receipt;
      const passed = receipt?.authorId === authorId && receipt.passed && !!author?.success
        && receipt.revision === revision(author.output);
      return { name: source, passed, score: Number(passed), message: passed ? 'accepted' : 'pending' };
    });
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
