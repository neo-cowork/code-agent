import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import type { BackgroundUserQuestionPayload, PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import type { UserQuestionRequest, UserQuestionResponse } from '../../../shared/contract/question';
import { backgroundQuestionCopy } from '../../../shared/i18n/backgroundQuestion';
import { IPC_CHANNELS } from '../../../shared/ipc';
import { getBackgroundSubagentRegistry } from '../../agent/backgroundSubagentRegistry';
import { scheduleBackgroundSubagentIdleWake } from '../../agent/backgroundSubagentIdleWake';
import { buildSubagentCompletionRecord, formatSystemReminderForCompletions, type SubagentCompletionRecord } from '../../agent/subagentCompletionNotification';
import { AppWindow } from '../../platform';
import { markDecisionRequestExpired } from '../../permissions/userDecision';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { getDatabase } from '../../services/core/databaseService';
import type { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';
import { getAuthService } from '../../services/auth/authService';
import type { TaskManagerEvent } from '../../task/taskManagerTypes';
import { USER_QUESTION_DECISION_KIND } from './backgroundQuestionLedger';

interface RecoveredQuestion {
  request: BackgroundUserQuestionPayload['request'] & { requesterName: string; helperStopped: true };
  repo: PendingApprovalRepository;
  helperId: string;
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
  responding: boolean;
}

const recovered = new Map<string, RecoveredQuestion>();
const heldCompletions = new Map<string, SubagentCompletionRecord>();

function accessible(sessionId: string): boolean {
  return Boolean(getDatabase().getSession(sessionId, { userId: getAuthService().getCurrentUser()?.id ?? null }));
}

export function listRecoveredBackgroundQuestions(): UserQuestionRequest[] {
  return Array.from(recovered.values(), ({ request }) => request).filter(({ sessionId }) => accessible(sessionId));
}

function parseQuestion(row: PendingApprovalRecord): BackgroundUserQuestionPayload | undefined {
  try {
    const payload = JSON.parse(row.payloadJson) as BackgroundUserQuestionPayload;
    const request = payload?.request;
    const helperId = request?.agentId ?? request?.requesterTaskId;
    if (request?.id === row.id && helperId && helperId === row.agentId
      && payload.sessionId && payload.sessionId === row.coordinatorId
      && request.sessionId === payload.sessionId && typeof payload.requesterName === 'string'
      && Array.isArray(request.questions) && request.questions.length > 0
      && request.questions.every((question) => typeof question?.question === 'string'
        && typeof question.header === 'string' && Array.isArray(question.options))) return payload;
  } catch {
    // Invalid rows cannot create answerable cards.
  }
  return undefined;
}

function settleRow(repo: PendingApprovalRepository, id: string, outcome: string, now: number): void {
  repo.resolve({ id, status: outcome === 'handoff' ? 'approved' : 'rejected', feedback: outcome, resolvedAt: now });
}

export function hydrateRecoveredBackgroundQuestions(repo: PendingApprovalRepository, now = Date.now()): void {
  for (const row of repo.listByKindAndStatus('user_question', 'pending')) {
    if (recovered.has(row.id)) continue;
    const expiresAt = row.submittedAt + INTERACTION_TIMEOUTS.PARKED_APPROVAL;
    const payload = parseQuestion(row);
    if (!payload || !row.agentId || expiresAt <= now || !getDatabase().getSession(payload.sessionId)) {
      settleRow(repo, row.id, expiresAt <= now ? 'expired' : 'unavailable', now);
      continue;
    }
    // If the process died after the normal chat entry saved the answer, it already owns continuation.
    if (getDatabase().getMessageById(payload.sessionId, row.id, { includeRewound: true })?.role === 'user') {
      settleRow(repo, row.id, 'handoff', now);
      continue;
    }
    const request = { ...payload.request, requesterName: payload.requesterName, helperStopped: true } as const;
    const entry: RecoveredQuestion = {
      request, repo, helperId: row.agentId, expiresAt, responding: false,
      timer: setTimeout(() => expireQuestion(entry), expiresAt - now),
    };
    entry.timer.unref?.();
    recovered.set(row.id, entry);
  }
}

function hasRecoveredQuestion(agentId: string): boolean {
  return [...recovered.values()].some(({ helperId }) => helperId === agentId);
}

export function shouldHoldInterruptedQuestionWake(agentId: string): boolean {
  if (hasRecoveredQuestion(agentId)) return true;
  const db = getDatabase();
  return db.isReady && db.getPendingApprovalRepo().hasRecoveredQuestionDisposition(agentId);
}

export function holdInterruptedQuestionCompletion(record: SubagentCompletionRecord): void {
  if (hasRecoveredQuestion(record.agentId)) heldCompletions.set(record.agentId, record);
}

function completionFor({ request, helperId }: RecoveredQuestion): SubagentCompletionRecord {
  if (request.requesterTaskId) {
    return buildSubagentCompletionRecord({
      agentId: helperId,
      sessionId: request.sessionId,
      title: request.requesterName,
      kind: 'user_visible',
      status: 'failed',
      error: 'The app restarted while this helper was waiting for an answer.',
    });
  }
  return heldCompletions.get(helperId) ?? getBackgroundSubagentRegistry().recordInterruptedCompletion({
    agentId: helperId,
    sessionId: request.sessionId,
    title: request.requesterName,
    completionKind: 'user_visible',
  }, { enqueue: false });
}

function finishQuestion(entry: RecoveredQuestion, outcome: 'handoff' | 'dismissed' | 'expired'): void {
  const { request, helperId } = entry;
  settleRow(entry.repo, request.id, outcome, Date.now());
  clearTimeout(entry.timer);
  recovered.delete(request.id);
  AppWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.USER_QUESTION_CLOSED, {
    id: request.id,
    sessionId: request.sessionId,
  });
  // 会话行上的「等你确认」由宿主按剩余待答重算，让每个窗口重读会话列表。
  AppWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
  if (hasRecoveredQuestion(helperId)) return;
  if (outcome !== 'handoff' && !entry.repo.hasRecoveredQuestionDisposition(helperId, 'handoff')) {
    const completion = completionFor(entry);
    const disposition = outcome === 'dismissed'
      ? 'The helper asked the question before the restart. The user dismissed the question after the restart.'
      : 'The helper asked the question before the restart. The question expired unanswered.';
    const record = { ...completion, content: `${completion.content}\n${disposition}` };
    const registry = getBackgroundSubagentRegistry();
    registry.restoreCompletionNotifications([record]);
    scheduleBackgroundSubagentIdleWake(record);
  }
  heldCompletions.delete(helperId);
}

function expireQuestion(entry: RecoveredQuestion): void {
  if (entry.responding || !recovered.has(entry.request.id)) return;
  markDecisionRequestExpired(entry.request.id, USER_QUESTION_DECISION_KIND);
  finishQuestion(entry, 'expired');
}

async function continueMainChat(entry: RecoveredQuestion, response: Extract<UserQuestionResponse, { answers: unknown }>): Promise<void> {
  const { request } = entry;
  const answers = request.questions.map(({ question, header }) => {
    const value = Object.hasOwn(response.answers, header) ? response.answers[header] : undefined;
    const answer = Array.isArray(value) ? value.join(', ') : value;
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('USER_QUESTION_ANSWER_REQUIRED');
    return { question, answer };
  });
  const content = backgroundQuestionCopy[resolveSessionTaskResultLocale()].handoff(request.requesterName, answers);
  const [
    { AgentAppServiceImpl }, { getTaskManager }, { getConfigService }, { getApplicationRunRegistry }, { getSessionManager },
  ] = await Promise.all([
    import('../../app/agentAppService'),
    import('../../task/TaskManager'),
    import('../../services/core/configService'),
    import('../../app/applicationRunRegistry'),
    import('../../services/infra/sessionManager'),
  ]);
  const taskManager = getTaskManager();
  const session = await getSessionManager().getSession(request.sessionId, Number.MAX_SAFE_INTEGER, { messageSource: 'ledger' });
  if (!session) throw new Error('SESSION_NOT_ACCESSIBLE');
  if (!taskManager.setSessionContextIfIdle(request.sessionId, session.messages)) {
    throw new Error('USER_QUESTION_MAIN_CHAT_BUSY');
  }
  const service = new AgentAppServiceImpl(() => taskManager, getConfigService, () => request.sessionId, () => {}, getApplicationRunRegistry());
  const envelope = {
    content,
    sessionId: request.sessionId,
    clientMessageId: request.id,
    options: { turnSystemContext: [formatSystemReminderForCompletions([completionFor(entry)])] },
  };
  // Host-started turns have no optimistic renderer bubble. Acknowledge only once
  // the normal chat path has saved the user message, even when admission queues it.
  await new Promise<void>((resolve, reject) => {
    const acknowledge = (): boolean => {
      const message = getDatabase().getMessageById(request.sessionId, request.id, { includeRewound: true });
      if (message?.role !== 'user') return false;
      unsubscribe();
      finishQuestion(entry, 'handoff');
      taskManager.broadcastPersistedMessage(request.sessionId, message);
      resolve();
      return true;
    };
    const onFailure = (error: unknown): void => {
      unsubscribe();
      reject(error);
    };
    const onIdle = ({ sessionId }: TaskManagerEvent): void => {
      if (sessionId !== request.sessionId || taskManager.getSessionState(sessionId).status !== 'idle') return;
      try {
        if (!acknowledge()) onFailure(new Error('USER_QUESTION_HANDOFF_NOT_SAVED'));
      } catch (error) {
        onFailure(error);
      }
    };
    const stopObserving = taskManager.observeAgentEvents((sessionId, _event, taskId) => {
      if (sessionId !== request.sessionId || taskId) return;
      try {
        acknowledge();
      } catch (error) {
        onFailure(error);
      }
    });
    const unsubscribe = (): void => {
      stopObserving();
      taskManager.off('state_change', onIdle);
    };
    taskManager.on('state_change', onIdle);
    void service.sendMessage(envelope).then(() => {
      if (!recovered.has(request.id) || acknowledge()) return;
      if (taskManager.getSessionState(request.sessionId).status !== 'queued') {
        throw new Error('USER_QUESTION_HANDOFF_NOT_SAVED');
      }
    }).catch((error: unknown) => {
      unsubscribe();
      if (!recovered.has(request.id)) return;
      try {
        if (!acknowledge()) reject(error);
      } catch (acknowledgmentError) {
        reject(acknowledgmentError);
      }
    });
  });
}

export async function respondToRecoveredBackgroundQuestion(response: UserQuestionResponse): Promise<boolean> {
  const entry = recovered.get(response.requestId);
  if (!entry) return false;
  if (!accessible(entry.request.sessionId)) throw new Error('SESSION_NOT_ACCESSIBLE');
  if (entry.responding) throw new Error('USER_QUESTION_RESPONSE_PENDING');
  if (entry.expiresAt <= Date.now()) {
    expireQuestion(entry);
    return true;
  }
  if (response.delegated) throw new Error('USER_QUESTION_HELPER_STOPPED');
  if (response.declined) {
    finishQuestion(entry, 'dismissed');
    return true;
  }
  entry.responding = true;
  try {
    await continueMainChat(entry, response);
  } finally {
    entry.responding = false;
    if (entry.expiresAt <= Date.now()) expireQuestion(entry);
  }
  return true;
}
