// ============================================================================
// promptUserInChat — 共享「会话内交互」round-trip（Slice A 地基）
//
// 抽自 AskUserQuestion（src/host/tools/modules/planning/askUserQuestion.ts）的
// IPC round-trip，供任意 tool 内部复用（成本确认等）。复用同一条
// USER_QUESTION_ASK/RESPONSE 通道 + 同一个 pending map + 同一个 once-guard
// handler，渲染层无需区分来源。electron / web(SSE) 共用 platform 抽象。
//
// 调用方语义：
// - no-renderer：CLI/headless 无浏览器连接 → 调用方决定 fallback（成本确认=不花钱）
// - answered：拿到用户选择
// - declined：用户主动拒绝回答
// - delegated：用户明确把选择交给后台助手
// - timeout：无交互 renderer 的等待路径超时
// - aborted：运行取消 / 会话切换
// ============================================================================
import type {
  UserQuestion,
  UserQuestionRequest,
  UserQuestionResponse,
} from '../../../shared/contract';
import { normalizeUserQuestionOption } from '../../../shared/contract/askUserQuestion';
import { IPC_CHANNELS } from '../../../shared/ipc';
import { AppWindow, hasInteractiveUi, ipcHost } from '../../platform';
import { resolveBackgroundQuestionReminderMs } from '../../../shared/constants/backgroundQuestion';
import { UNNAMED_DYNAMIC_AGENT } from '../../../shared/constants/agent';
import { backgroundQuestionCopy } from '../../../shared/i18n/backgroundQuestion';
import { getBackgroundSubagentRegistry } from '../../agent/backgroundSubagentRegistry';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import type { PendingApprovalRepository } from '../../services/core/repositories/PendingApprovalRepository';
import { USER_QUESTION_DECISION_KIND, persistBackgroundQuestion } from './backgroundQuestionLedger';
import {
  hydrateRecoveredBackgroundQuestions,
  listRecoveredBackgroundQuestions,
  respondToRecoveredBackgroundQuestion,
} from './recoveredBackgroundQuestions';
import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import {
  canOfferRegisteredUserQuestion,
  cancelRegisteredUserQuestion,
  offerRegisteredUserQuestion,
} from '../../services/capabilities/hostCapabilityPorts';
import { createLogger } from '../../services/infra/logger';
import {
  headlessDecisionTimeoutReason,
  markDecisionRequestExpired,
  notifyDecisionNeeded,
  notifyIfLateDecisionResponse,
} from '../../permissions/userDecision';
import { holdStallClock } from '../../agent/stallObserver';
import { withApprovalTrace } from '../../telemetry/telemetryService';

const logger = createLogger('UserQuestionPrompt');

export type PromptUserStatus = 'answered' | 'declined' | 'delegated' | 'no-renderer' | 'timeout' | 'aborted';

export interface PromptUserResult {
  status: PromptUserStatus;
  response?: UserQuestionResponse;
  reason?: string;
}

export interface PromptUserOptions {
  sessionId?: string;
  agentId?: string;
  requesterTask?: { id: string; name: string };
  abortSignal?: AbortSignal;
  /** 覆盖无交互 renderer 路径的默认超时（INTERACTION_TIMEOUTS.USER_QUESTION）。 */
  timeoutMs?: number;
  waitForBackgroundAnswer?: <T>(answer: Promise<T>) => Promise<T>;
  bindOverflow?: (id: string, answer: (label: string) => void) => () => void;
  /** 桌面通知（best-effort）。 */
  notify?: { title: string; body: string };
}

const pending = new Map<string, {
  request: UserQuestionRequest;
  resolve: (r: UserQuestionResponse) => void;
  timeout: ReturnType<typeof setTimeout>;
  reminder?: ReturnType<typeof setTimeout>;
  unbind?: () => void;
  settle?: ReturnType<typeof persistBackgroundQuestion>;
}>();

export function listPendingUserQuestions(): UserQuestionRequest[] {
  return [...Array.from(pending.values(), ({ request }) => request), ...listRecoveredBackgroundQuestions()];
}

let handlerRegistered = false;

function closePendingQuestion(
  request: UserQuestionRequest,
  outcome: 'answered' | 'declined' | 'cancelled' | 'expired',
): void {
  const entry = pending.get(request.id);
  if (!entry) return;
  entry.settle?.(outcome);
  clearTimeout(entry.timeout);
  clearTimeout(entry.reminder);
  pending.delete(request.id);
  entry.unbind?.();
  // 前台提问没有 agentId / requesterTaskId，已经开着的其他窗口也要收卡。
  AppWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.USER_QUESTION_CLOSED, {
    id: request.id,
    sessionId: request.sessionId,
  });
  // 会话行上的「等你确认」由宿主按剩余待答重算，让每个窗口重读会话列表。
  AppWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
}

function questionSettlement(response: UserQuestionResponse) {
  if (response.delegated === true) return { outcome: 'answered' as const, answer: { delegated: true } };
  return response.declined === true
    ? { outcome: 'answered' as const, answer: { declined: true as const, ...(response.reason ? { reason: response.reason } : {}) } }
    : { outcome: 'answered' as const, answer: { answers: response.answers } };
}

function settleUserQuestionResponse(response: UserQuestionResponse): void {
  const p = pending.get(response.requestId);
  if (!p) {
    notifyIfLateDecisionResponse(response.requestId);
    return;
  }
  if (response.delegated === true && !p.request.agentId && !p.request.requesterTaskId) return;
  closePendingQuestion(p.request, response.declined ? 'declined' : 'answered');
  cancelRegisteredUserQuestion(response.requestId, questionSettlement(response));
  p.resolve(response);
}

function ensureResponseHandler(): void {
  if (handlerRegistered) return;
  handlerRegistered = true;
  ipcHost.handle(
    IPC_CHANNELS.USER_QUESTION_RESPONSE,
    async (_event, response: UserQuestionResponse) => {
      if (!await respondToRecoveredBackgroundQuestion(response)) settleUserQuestionResponse(response);
    },
  );
}

export function hydrateUserQuestionsAtBoot(repo: PendingApprovalRepository, now?: number): void {
  hydrateRecoveredBackgroundQuestions(repo, now);
  ensureResponseHandler();
}

function helperName(agentId: string): string {
  const helper = getBackgroundSubagentRegistry().getStatus(agentId);
  const name = helper?.displayName?.trim();
  if (name && name !== UNNAMED_DYNAMIC_AGENT && name !== agentId) return name;
  return helper?.title?.trim() || backgroundQuestionCopy[resolveSessionTaskResultLocale()].helper;
}

/**
 * 把一组问题推到会话区，阻塞等待用户选择。
 * 不做参数校验 / 权限（由调用方负责），只负责 round-trip。
 */
export async function promptUserInChat(
  questions: UserQuestion[],
  opts: PromptUserOptions = {},
): Promise<PromptUserResult> {
  if (opts.abortSignal?.aborted) return { status: 'aborted' };

  ensureResponseHandler();

  const normalizedQuestions = questions.map((question) => ({
    ...question,
    options: question.options.map(normalizeUserQuestionOption),
  }));
  const request: UserQuestionRequest = {
    id: `q-${Date.now()}-${crypto.randomUUID().split('-')[0]}`,
    sessionId: opts.sessionId,
    ...(opts.agentId ? { agentId: opts.agentId }
      : opts.requesterTask ? { requesterTaskId: opts.requesterTask.id, requesterName: opts.requesterTask.name } : {}),
    ...(opts.bindOverflow ? { backgroundTaskOverflow: true } : {}),
    questions: normalizedQuestions,
    timestamp: Date.now(),
  };

  const mainWindow = AppWindow.getAllWindows()[0];
  const hasInteractiveRenderer = Boolean(mainWindow && hasInteractiveUi());
  const hasVoiceQuestionRoute = canOfferRegisteredUserQuestion(opts.sessionId);
  if (!hasInteractiveRenderer && !hasVoiceQuestionRoute) {
    return { status: 'no-renderer' };
  }

  const helperId = request.agentId ?? request.requesterTaskId;
  const releaseHold = holdStallClock(opts.agentId ? undefined : opts.sessionId);
  try {
    return await withApprovalTrace('ask_user', async () => {
      if (opts.abortSignal?.aborted) return { status: 'aborted' };
      const timeoutMs = opts.timeoutMs ?? INTERACTION_TIMEOUTS.USER_QUESTION;
      const background = helperId && hasInteractiveRenderer && opts.timeoutMs === undefined;
      const notify = opts.notify ?? (background ? {
        title: backgroundQuestionCopy[resolveSessionTaskResultLocale()].notificationTitle,
        body: request.questions[0]?.question ?? '',
      } : undefined);
      let abortWait = () => {};
      const settle = background && helperId
        ? persistBackgroundQuestion(request, request.requesterName ?? helperName(helperId), () => abortWait())
        : undefined;
      const responsePromise = new Promise<UserQuestionResponse>((resolve, reject) => {
        abortWait = () => {
          if (!pending.has(request.id)) return;
          closePendingQuestion(request, 'cancelled');
          cancelRegisteredUserQuestion(request.id, { outcome: 'cancelled' });
          reject(new Error('aborted'));
        };
        const timeout = setTimeout(() => {
          closePendingQuestion(request, 'expired');
          cancelRegisteredUserQuestion(request.id, { outcome: 'expired' });
          markDecisionRequestExpired(request.id, USER_QUESTION_DECISION_KIND);
          if (hasInteractiveRenderer) {
            logger.warn('Interactive user question expired after 24h backstop', {
              requestId: request.id,
              sessionId: request.sessionId,
            });
          }
          reject(new Error(hasInteractiveRenderer ? 'parked-timeout' : 'timeout'));
        }, hasInteractiveRenderer ? INTERACTION_TIMEOUTS.PARKED_APPROVAL : timeoutMs);
        const reminderDelay = resolveBackgroundQuestionReminderMs();
        const reminder = background && notify && reminderDelay < INTERACTION_TIMEOUTS.PARKED_APPROVAL
          ? setTimeout(() => {
            notifyDecisionNeeded({ sessionId: opts.sessionId, ...notify });
            logger.info('Background helper question reminder sent', { requestId: request.id });
          }, reminderDelay)
          : undefined;
        const unbind = opts.bindOverflow?.(request.id, (label) => settleUserQuestionResponse({
          requestId: request.id, answers: { [questions[0].header]: label },
        }));
        pending.set(request.id, { request, resolve, timeout, reminder, settle, unbind });
        opts.abortSignal?.addEventListener('abort', abortWait, { once: true });
      });

      try {
        if (hasInteractiveRenderer) {
          mainWindow?.webContents.send(IPC_CHANNELS.USER_QUESTION_ASK, request);
          if (helperId) {
            logger.info('Background helper question sent', {
              requestId: request.id,
              sessionId: request.sessionId,
              ...(request.agentId ? { agentId: request.agentId } : { taskId: request.requesterTaskId }),
            });
          }
        }
        const voiceOffered = offerRegisteredUserQuestion(request, settleUserQuestionResponse);
        if (!hasInteractiveRenderer && !voiceOffered) {
          closePendingQuestion(request, 'cancelled');
          logger.warn('user question route disappeared before delivery', {
            requestId: request.id,
            sessionId: request.sessionId,
          });
          opts.abortSignal?.removeEventListener('abort', abortWait);
          return { status: 'no-renderer' };
        }
      } catch (error) {
        closePendingQuestion(request, 'cancelled');
        cancelRegisteredUserQuestion(request.id, { outcome: 'cancelled' });
        opts.abortSignal?.removeEventListener('abort', abortWait);
        throw error;
      }

      try {
        if (notify) notifyDecisionNeeded({ sessionId: opts.sessionId, ...notify });

        const response = await (opts.requesterTask && opts.waitForBackgroundAnswer
          ? opts.waitForBackgroundAnswer(responsePromise)
          : responsePromise);
        if (response.delegated === true) return { status: 'delegated', response };
        return { status: response.declined === true ? 'declined' : 'answered', response };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'aborted' || opts.abortSignal?.aborted) return { status: 'aborted' };
        return {
          status: 'timeout',
          reason: hasInteractiveRenderer
            ? '等待用户回答超过 24 小时，停车请求已按安全兜底拒绝。'
            : headlessDecisionTimeoutReason(timeoutMs),
        };
      } finally {
        opts.abortSignal?.removeEventListener('abort', abortWait);
      }
    }, opts.sessionId);
  } finally {
    releaseHold();
  }
}
