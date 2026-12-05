import type { UserQuestion } from '../../../shared/contract';
import type { ToolContext } from '../../protocol/tools';
import { isCrossSessionDelegationEnabled } from './crossSessionDelegationFlag';
import { projectSessionCandidates } from './delegationCandidates';
import { ambiguousCandidateNames, evaluateClarifyGuard } from './delegationClarifyGuard';
import { getDelegationCandidateSecret, getDelegationToolRuntime, readOriginUserMessage } from './delegationToolRuntime';

/** Normalize only questions that can be tied to an ambiguous cross-chat handoff. */
export function normalizeDelegationQuestions(questions: UserQuestion[], ctx: ToolContext): UserQuestion[] {
  if (!isCrossSessionDelegationEnabled() || !questions.some((q) => /会话|对话|\b(?:chat|session|conversation)\b/i.test(`${q.header} ${q.question}`))) return questions;
  const runtime = getDelegationToolRuntime(ctx);
  const message = readOriginUserMessage(runtime.getDb(), ctx.sessionId, ctx.sourceMessageId);
  if (!message || !/(?:发|转|交|派|投|send|forward|delegate)[\s\S]*(?:会话|对话|\b(?:chat|session|conversation)\b)/i.test(message)) return questions;
  const projection = projectSessionCandidates(runtime.listSessions(), {
    originSessionId: ctx.sessionId, now: runtime.now(), secret: getDelegationCandidateSecret(),
  });
  const candidates = projection.candidates.map(({ shortName, workspaceName }) => ({ shortName, workspaceName }));
  const verdict = evaluateClarifyGuard({ action: 'delegate_existing', candidates, chosenIndex: null, userMessage: message });
  if (verdict.kind !== 'clarify' || verdict.rule !== 'ambiguous_reference') return questions;
  const names = ambiguousCandidateNames(message, candidates).slice(0, 4);
  if (names.length < 2) return questions;
  return questions.map((question) => {
    const prompt = `${question.header} ${question.question}`;
    if (!/会话|对话|\b(?:chat|session|conversation)\b/i.test(prompt) || !/目标|哪(?:个|条|边|一)|\b(?:which|where|destination|target)\b/i.test(prompt)) return question;
    const options = names.map((label) => ({ label, description: '' }));
    return { ...question, multiSelect: false, options };
  });
}
