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
  abortSignal?: AbortSignal;
  /** 覆盖无交互 renderer 路径的默认超时（INTERACTION_TIMEOUTS.USER_QUESTION）。 */
  timeoutMs?: number;
  /** 桌面通知（best-effort）。 */
  notify?: { title: string; body: string };
}

const pending = new Map<
  string,
  { request: UserQuestionRequest; resolve: (r: UserQuestionResponse) => void; timeout: ReturnType<typeof setTimeout> }
>();

export function listPendingUserQuestions(): UserQuestionRequest[] {
  return Array.from(pending.values(), ({ request }) => request);
}

let handlerRegistered = false;

function closePendingQuestion(request: UserQuestionRequest): void {
  const entry = pending.get(request.id);
  if (!entry) return;
  clearTimeout(entry.timeout);
  pending.delete(request.id);
  if (request.agentId) {
    AppWindow.getAllWindows()[0]?.webContents.send(IPC_CHANNELS.USER_QUESTION_CLOSED, {
      id: request.id,
      sessionId: request.sessionId,
    });
  }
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
  if (response.delegated === true && !p.request.agentId) return;
  closePendingQuestion(p.request);
  cancelRegisteredUserQuestion(response.requestId, questionSettlement(response));
  p.resolve(response);
}

function ensureResponseHandler(): void {
  if (handlerRegistered) return;
  handlerRegistered = true;
  ipcHost.handle(
    IPC_CHANNELS.USER_QUESTION_RESPONSE,
    async (_event, response: UserQuestionResponse) => {
      settleUserQuestionResponse(response);
    },
  );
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
    ...(opts.agentId ? { agentId: opts.agentId } : {}),
    questions: normalizedQuestions,
    timestamp: Date.now(),
  };

  const mainWindow = AppWindow.getAllWindows()[0];
  const hasInteractiveRenderer = Boolean(mainWindow && hasInteractiveUi());
  const hasVoiceQuestionRoute = canOfferRegisteredUserQuestion(opts.sessionId);
  if (!hasInteractiveRenderer && !hasVoiceQuestionRoute) {
    return { status: 'no-renderer' };
  }

  const releaseHold = holdStallClock(opts.agentId ? undefined : opts.sessionId);
  try {
    return await withApprovalTrace('ask_user', async () => {
      if (opts.abortSignal?.aborted) return { status: 'aborted' };
      const timeoutMs = opts.timeoutMs ?? INTERACTION_TIMEOUTS.USER_QUESTION;
      let abortWait: (() => void) | undefined;
      const responsePromise = new Promise<UserQuestionResponse>((resolve, reject) => {
        const timeout = hasInteractiveRenderer
          ? setTimeout(() => {
            closePendingQuestion(request);
            cancelRegisteredUserQuestion(request.id, { outcome: 'expired' });
            markDecisionRequestExpired(request.id, '用户问题');
            logger.warn('Interactive user question expired after 24h backstop', {
              requestId: request.id,
              sessionId: request.sessionId,
            });
            reject(new Error('parked-timeout'));
          }, INTERACTION_TIMEOUTS.PARKED_APPROVAL)
          : setTimeout(() => {
            closePendingQuestion(request);
            cancelRegisteredUserQuestion(request.id, { outcome: 'expired' });
            markDecisionRequestExpired(request.id, '用户问题');
            reject(new Error('timeout'));
          }, timeoutMs);
        pending.set(request.id, { request, resolve, timeout });

        if (opts.abortSignal) {
          abortWait = () => {
            if (!pending.has(request.id)) return;
            closePendingQuestion(request);
            cancelRegisteredUserQuestion(request.id, { outcome: 'cancelled' });
            reject(new Error('aborted'));
          };
          opts.abortSignal.addEventListener('abort', abortWait, { once: true });
        }
      });

      try {
        if (hasInteractiveRenderer) {
          mainWindow?.webContents.send(IPC_CHANNELS.USER_QUESTION_ASK, request);
          if (request.agentId) {
            logger.info('Background helper question sent', {
              requestId: request.id,
              sessionId: request.sessionId,
              agentId: request.agentId,
            });
          }
        }
        const voiceOffered = offerRegisteredUserQuestion(request, settleUserQuestionResponse);
        if (!hasInteractiveRenderer && !voiceOffered) {
          closePendingQuestion(request);
          logger.warn('user question route disappeared before delivery', {
            requestId: request.id,
            sessionId: request.sessionId,
          });
          if (abortWait) opts.abortSignal?.removeEventListener('abort', abortWait);
          return { status: 'no-renderer' };
        }
      } catch (error) {
        closePendingQuestion(request);
        cancelRegisteredUserQuestion(request.id, { outcome: 'cancelled' });
        if (abortWait) opts.abortSignal?.removeEventListener('abort', abortWait);
        throw error;
      }

      try {
        if (opts.notify) {
          notifyDecisionNeeded({
            sessionId: opts.sessionId,
            title: opts.notify.title,
            body: opts.notify.body,
          });
        }

        const response = await responsePromise;
        if (response.delegated === true) return { status: 'delegated', response };
        return { status: response.declined === true ? 'declined' : 'answered', response };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'aborted') return { status: 'aborted' };
        return {
          status: 'timeout',
          reason: hasInteractiveRenderer
            ? '等待用户回答超过 24 小时，停车请求已按安全兜底拒绝。'
            : headlessDecisionTimeoutReason(timeoutMs),
        };
      } finally {
        if (abortWait) opts.abortSignal?.removeEventListener('abort', abortWait);
      }
    }, opts.sessionId);
  } finally {
    releaseHold();
  }
}
