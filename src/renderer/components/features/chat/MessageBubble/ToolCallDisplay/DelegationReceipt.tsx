import { CloudBudgetNotice } from '../../CloudBudgetNotice';
import React from 'react';
import { RotateCcw } from 'lucide-react';
import { actionReceiptCause } from '@shared/i18n/backgroundTaskStop';
import { classifyAgentError } from '@shared/utils/agentErrorClassification';
import type { Translations } from '../../../../../i18n';
import { useI18n } from '../../../../../hooks/useI18n';
import { useAppStore } from '../../../../../stores/appStore';
import { useBackgroundTaskStore } from '../../../../../stores/backgroundTaskStore';
import { useSessionStore } from '../../../../../stores/sessionStore';
import { useSessionListLoadStore } from '../../../../../stores/sessionListPagination';
import { Button } from '../../../../primitives/Button';
import { describeLastToolFailure, describeLastToolStep, hasPendingActivityApproval, resolveAgentActivityStepStatus } from '../../../../../utils/agentActivity';
import { agentFailureCopy } from '../../../../../utils/agentFailureCopy';
import { openExternalLink } from '../../../../../utils/platform';
import { useMemberViewStore } from '../../../../../stores/memberViewStore';
import { useDelegationRetry } from '../../../../../hooks/useDelegationRetry';
import { DeleteIncompleteActions } from '../../../background/DeleteIncompleteActions';
import { GuiTakeoverDisclosureRows } from '../../../GuiTakeoverDisclosureRows';
import { DelegationLeftoverShells } from './DelegationLeftoverShells';
import type { DelegationPresentation } from './delegationPresentation';
import { interpolatePlural } from '../../../../../i18n/interpolate';

const HEADLINE_SENTENCE_END = /[。.!！?？]+$/u;

/** 状态后缀非空时，去掉标题句末标点，避免句号和状态词贴在分隔符两侧。不改 presentation.title。 */
function headlineDisplayTitle(title: string, suffix: string): string {
  return suffix ? title.replace(HEADLINE_SENTENCE_END, '') : title;
}

export function DelegationHeader({ presentation }: { presentation: DelegationPresentation }) {
  const { t } = useI18n();
  const waitingApproval = useAppStore((state) => presentation.state === 'working'
    && hasPendingActivityApproval(presentation.activityIds, presentation.sessionId, state));
  const { cloudQueuePosition, queuedAhead } = presentation;
  // Older receipts may pair a cloud position with a local queue count.
  const template = presentation.state === 'queued' && cloudQueuePosition === undefined
    ? t.sessionTaskPresentation.queued
    : presentation.state === 'queued' && queuedAhead !== undefined && cloudQueuePosition === queuedAhead + 1
    ? interpolatePlural(t.chat.delegationReceipt.queuedWithAhead, queuedAhead)
    : waitingApproval
      ? t.chat.delegationReceipt.headlines.waitingApproval
      : presentation.outcomeKey
        ? t.outcomeWords[presentation.outcomeKey].assistant.label
        : t.chat.delegationReceipt.headlines[presentation.state];
  const [prefix, suffix = ''] = template.replace('{n}', String(cloudQueuePosition)).split('{name}');
  const shownTitle = headlineDisplayTitle(presentation.title, suffix);
  const headline = `${prefix}${shownTitle}${suffix}`;
  return (
    <div className={`min-w-0 flex-1 font-sans text-xs leading-5 text-zinc-200 ${waitingApproval ? 'flex' : presentation.state === 'declined' || presentation.state === 'queued' || presentation.state === 'awaitingStart' ? 'whitespace-normal' : 'truncate'}`} title={headline} data-testid="delegation-headline">
      {prefix && <span className="text-zinc-500">{prefix}</span>}
      <span className={waitingApproval ? 'min-w-0 truncate font-semibold' : 'font-semibold'} title={shownTitle}>{shownTitle}</span>
      {suffix && <span className={waitingApproval ? 'shrink-0 whitespace-pre text-badge-warning' : 'text-zinc-500'}>{suffix}</span>}
    </div>
  );
}

/** 目标会话还在才给入口；列表已读完（无更早分页）却找不到它 = 已删除/归档。 */
function useTargetSessionAvailable(targetSessionId: string | undefined): boolean {
  const listed = useSessionStore((state) => Boolean(targetSessionId) && state.sessions.some((session) => session.id === targetSessionId));
  const hasOlder = useSessionStore((state) => state.hasOlderSessions);
  const settled = useSessionListLoadStore((state) => state.settled);
  return Boolean(targetSessionId) && (listed || hasOlder || !settled);
}

function receiptFailureCopy({ state, failureCode, failure, sentActions }: DelegationPresentation, t: Translations) {
  if (state !== 'failed') return failure;
  // Do not let a rate-limit-like file name or error replace a receipt and its safety check.
  if (!failureCode && failure && (sentActions || actionReceiptCause(failure) !== failure)) return failure;
  if (!failureCode && failure && classifyAgentError({ message: failure })?.category === 'rate_limited') {
    return t.agentError.shortReasons.rate_limited;
  }
  return agentFailureCopy(failureCode, t, failure);
}

export function DelegationReceipt({ presentation }: { presentation: DelegationPresentation }) {
  const { t } = useI18n();
  const openPreview = useAppStore((state) => state.openPreview);
  // 审批未决时活动行不得谎报完成态（N-APPROVAL-PENDING-STATUS-COPY）：连接器写
  // 步在审批卡挂着时亮「请求…」词形，卡一答完、工具在跑就落「正在…」词形。
  const pendingPermissionRequest = useAppStore((state) => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore((state) => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore((state) => state.queuedPermissionRequests);
  const targetAvailable = useTargetSessionAvailable(presentation.targetSessionId);
  const failure = receiptFailureCopy(presentation, t);
  const toolFailure = presentation.state === 'working' || presentation.state === 'cancelled'
    ? undefined
    : describeLastToolFailure(presentation.toolFailure, t);

  const showGuiDisclosures = presentation.state !== 'cancelled' && presentation.state !== 'failed';
  const guiDisclosures = showGuiDisclosures
    ? <GuiTakeoverDisclosureRows disclosures={presentation.guiDisclosures} />
    : null;

  if (presentation.budgetBlock) return <CloudBudgetNotice block={presentation.budgetBlock} />;

  if (presentation.outcomeKey === 'waiting-user-action') {
    return (
      <div className="ml-6 mt-0.5 text-xs leading-5 text-badge-warning" data-testid="delegation-activity">
        {guiDisclosures}
        {t.outcomeWords['waiting-user-action'].detail.reason}
      </div>
    );
  }

  if (presentation.state === 'working') {
    const status = resolveAgentActivityStepStatus({
      step: presentation.lastToolStep,
      working: true,
      activityIds: presentation.activityIds,
      sessionId: presentation.sessionId ?? null,
      permission: { pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests },
    });
    return (
      <div className="ml-6 mt-0.5 truncate text-xs leading-5 text-zinc-500" data-testid="delegation-activity">
        {guiDisclosures}
        {describeLastToolStep(presentation.lastToolStep, t, status)}
      </div>
    );
  }

  return (
    <div className="ml-6 mt-0.5 space-y-0.5 text-xs leading-5 text-zinc-500" data-testid="delegation-receipt">
      {guiDisclosures}
      {presentation.stepCount !== undefined && (
        <div>{interpolatePlural(presentation.state === 'completed' ? t.chat.delegationReceipt.steps : t.chat.delegationReceipt.stepsNotDone, presentation.stepCount)}</div>
      )}
      {presentation.outputs.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span>{t.chat.delegationReceipt.output}</span>
          {presentation.outputs.map((output) => (
            <button
              key={output.id}
              type="button"
              className="max-w-[240px] truncate rounded bg-white/[0.04] px-1.5 py-0.5 text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100"
              title={output.target}
              onClick={() => {
                if (output.kind === 'file') openPreview(output.target);
                else openExternalLink(output.target);
              }}
            >
              {output.label}
            </button>
          ))}
        </div>
      )}
      {targetAvailable && presentation.targetSessionId && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-1.5 !h-7 !rounded-md border border-border-default !bg-transparent !px-2.5 !py-0.5 text-xs leading-5 !text-zinc-300 hover:!border-border-hover hover:!bg-surface-hover hover:!text-zinc-100"
          data-testid="delegation-view-target"
          onClick={() => { void useSessionStore.getState().switchSession(presentation.targetSessionId as string); }}
        >
          {t.chat.delegationReceipt.viewTargetSession}
        </Button>
      )}
      {presentation.branch && (
        <div data-testid="delegation-branch">
          {t.chat.delegationReceipt.mergeBranch.replace('{branch}', presentation.branch)}
        </div>
      )}
      {failure && (
        <div className={`break-words text-badge-danger ${presentation.sentActions || actionReceiptCause(failure) !== failure ? '' : 'line-clamp-2'}`} data-testid="delegation-failure">
          {failure}
        </div>
      )}
      {toolFailure && (
        <div className="break-words" data-testid="delegation-tool-failure">
          <span className="text-badge-danger">{toolFailure.summary}</span>
          {toolFailure.detail && <span className="text-zinc-400"> · {toolFailure.detail}</span>}
        </div>
      )}
      <DelegationLeftoverShells presentation={presentation} />
      {(presentation.state === 'failed' || presentation.state === 'cancelled') && (
        <DelegationRetryActions presentation={presentation} />
      )}
    </div>
  );
}

function useIsSupersededCancelledReceipt(presentation: DelegationPresentation): boolean {
  const cancelled = presentation.state === 'cancelled';
  const endedAt = presentation.endedAt;
  const sessionId = presentation.sessionId;
  const hasNewerTask = useBackgroundTaskStore((state) => {
    if (!cancelled || endedAt === undefined) return false;
    return state.tasks.some((candidate) => (
      candidate.id !== presentation.memberId
      && (!sessionId || !candidate.sessionId || candidate.sessionId === sessionId)
      && candidate.createdAt > endedAt
    ));
  });
  const hasNewerUserMessage = useSessionStore((state) => {
    if (!cancelled || endedAt === undefined) return false;
    if (sessionId && state.currentSessionId && sessionId !== state.currentSessionId) return false;
    return Boolean(state.messages?.some((message) => (
      message.role === 'user' && !message.isMeta && message.timestamp > endedAt
    )));
  });
  return hasNewerTask || hasNewerUserMessage;
}

/** 失败或取消回执的两个出口：看成员详情（同成员条 chip 的视图）、一键把重做句作为普通用户消息发出。 */
function DelegationRetryActions({ presentation }: { presentation: DelegationPresentation }) {
  const { t } = useI18n();
  const text = t.delegationFailedActions;
  const { memberId } = presentation;
  const cancelled = presentation.state === 'cancelled';
  const task = (presentation.retryTitle ?? (cancelled ? '' : presentation.title)).trim();
  const retryIdentity = memberId ?? presentation.activityIds[0] ?? task;
  const retryPrefix = retryIdentity ? `delegation-retry-${retryIdentity}-` : '';
  const retry = useDelegationRetry(presentation.sessionId, retryPrefix, presentation.endedAt);
  const supersededCancelled = useIsSupersededCancelledReceipt(presentation);
  const draft = cancelled ? text.cancelledRetryDraft : text.retryDraft;
  const incomplete = presentation.state === 'failed' && presentation.outcomeKey === 'delete-incomplete';
  const retryDisabled = retry.disabled || !task;
  const showRetryButton = !incomplete && !presentation.retryUnavailable && (!cancelled || (!retryDisabled && !supersededCancelled));
  // Clicks, key presses or typing already went out: the first click asks the user to check the target first.
  const [confirming, setConfirming] = React.useState(false);
  const sendRetry = () => { setConfirming(false); void retry.send(draft.replace('{task}', task)); };

  if (!memberId && !incomplete && !showRetryButton) return null;

  if (confirming && showRetryButton) {
    return (
      <div className="mt-1.5 space-y-1.5" data-testid="delegation-retry-check-first">
        <div className="break-words text-badge-warning">{text.retryCheckFirst}</div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            data-testid="delegation-retry-confirm"
            className="!h-7 !rounded-md border border-badge-accent !bg-badge-accent !px-2.5 !py-0.5 text-xs leading-5 !text-badge-accent hover:brightness-110"
            disabled={retryDisabled}
            onClick={sendRetry}
          >
            {text.retryConfirm}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-testid="delegation-retry-cancel"
            className="!h-7 !rounded-md border border-border-default !bg-transparent !px-2.5 !py-0.5 text-xs leading-5 !text-zinc-300 hover:!border-border-hover hover:!bg-surface-hover hover:!text-zinc-100"
            onClick={() => setConfirming(false)}
          >
            {text.retryCancel}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="delegation-failed-actions">
      {incomplete ? (
        <DeleteIncompleteActions
          key={`${retryIdentity}-${presentation.endedAt}`}
          attemptId={retryIdentity}
          sessionId={presentation.sessionId}
          endedAt={presentation.endedAt}
          leftoverPaths={presentation.leftoverPaths}
        />
      ) : showRetryButton && (
        <Button
          variant="secondary"
          size="sm"
          data-testid="delegation-retry"
          leftIcon={<RotateCcw className="h-3 w-3" />}
          className="!h-7 !rounded-md border border-badge-accent !bg-badge-accent !px-2.5 !py-0.5 text-xs leading-5 !text-badge-accent hover:brightness-110 disabled:!border-border-muted disabled:!bg-btn-secondary-disabled disabled:!text-btn-secondary-disabled"
          disabled={retryDisabled}
          title={retry.showBusyHint || !task ? text.retryBusy : undefined}
          onClick={() => { if (presentation.sentActions) setConfirming(true); else sendRetry(); }}
        >
          {text.retry}
        </Button>
      )}
      {memberId && (
        <Button
          variant="secondary"
          size="sm"
          data-testid="delegation-view-details"
          className="!h-7 !rounded-md border border-border-default !bg-transparent !px-2.5 !py-0.5 text-xs leading-5 !text-zinc-300 hover:!border-border-hover hover:!bg-surface-hover hover:!text-zinc-100"
          onClick={() => useMemberViewStore.getState().setViewingMemberId(memberId)}
        >
          {text.viewDetails}
        </Button>
      )}
    </div>
  );
}
