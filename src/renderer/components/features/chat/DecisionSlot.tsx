// ============================================================================
// DecisionSlot - 输入框正上方的固定决策槽位
// ============================================================================
// 权限、提问、计划审批与中断恢复共享一个队列，一次只展示一张。权限卡内部仍按
// 危险与不可撤回写回优先，同级保持 pending → 当前会话 → global 的先来顺序。
// ============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import type { Message, PermissionRequest, StreamRecoverySnapshot, UserQuestionRequest } from '@shared/contract';
import { isEditableTool } from '@shared/contract';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { approvalPreviewBasename } from '../../../utils/approvalPreviewBasename';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../../../hooks/useI18n';
import { useAppStore } from '../../../stores/appStore';
import { useMemberViewStore } from '../../../stores/memberViewStore';
import { useRunControlStore } from '../../../stores/runControlStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useTaskStore } from '../../../stores/taskStore';
import { toast } from '../../../hooks/useToast';
import { buildStreamRecoveryMessage } from '../../../utils/streamRecoveryMessage';
import { humanizeInterruptedToolAction } from '../../../utils/streamInterruptionPresentation';
import { hasInterruptedReplyBody } from '../../../utils/streamInterruptionDecision';
import { describeSessionTaskApproval } from '../../PermissionDialog/sessionTaskApprovalPresentation';
import { normalizePermissionRequest } from '../../PermissionDialog/normalizePermissionRequest';
import { usePanelRecord } from '../../../hooks/useTeamRecord';
import { useTeamReadingStore } from '../../../stores/teamReadingStore';
import { waitingMembers } from '../../../utils/teamProgress';
import { teamDirection } from '../../../i18n/teamDirection';
import { StallNoticeLine } from './StallNoticeLine';
import { useSessionAgentRows } from '../../../hooks/useSessionAgentRows';
import { useAgentRowStallLevels } from '../../../hooks/useAgentRowStallLevels';
import { Button } from '../../primitives';
import { isEditableTarget } from '../../DecisionCard';
import { PermissionCard } from '../../PermissionDialog/PermissionCard';
import { DecisionCollapsedBar } from '../../DecisionCard';
import { isDangerousCommand } from '../../PermissionDialog/utils';
import { UserQuestionCard } from '../../UserQuestionCard';
import { PlanApprovalCard } from '../../PlanApprovalCard';
import type { PendingPlanApprovalTarget } from '../../../utils/planApprovalView';
import { resolveStreamInterruptionOutcomeKey } from '../../../i18n/outcomeWords';
import { hasCurrentTurnJevInjectionFlag } from '../../../utils/jevInjectionAdvisory';
import { ParkedApprovalCards } from './ParkedApprovalCards';
import { interpolatePlural } from '../../../i18n/interpolate';
import { setToastBottomObstruction } from '../../toastReserve';

const GLOBAL_PERMISSION_SESSION_ID = 'global';

interface DecisionSlotCandidate {
  request: PermissionRequest;
  sessionId: string | null;
  order: number;
}

interface StreamInterruptionDecision {
  snapshot: StreamRecoverySnapshot;
  retryMessage: Message;
  hasPartialText?: boolean;
  onContinue: (message: Message) => Promise<boolean>;
}

const INTERRUPT_DECISION_STORAGE_PREFIX = 'neo:interrupt:resolved:';

function interruptionDecisionKey(sessionId: string | null, turnId: string): string {
  return `${INTERRUPT_DECISION_STORAGE_PREFIX}${sessionId ?? 'unknown'}:${turnId}`;
}

function readInterruptionDecision(sessionId: string | null, turnId: string): boolean {
  try {
    return window.localStorage.getItem(interruptionDecisionKey(sessionId, turnId)) !== null;
  } catch {
    return false;
  }
}

function writeInterruptionDecision(sessionId: string | null, turnId: string, decision: 'continued' | 'abandoned'): void {
  try {
    window.localStorage.setItem(interruptionDecisionKey(sessionId, turnId), decision);
  } catch {
    // 本地水位只负责避免已裁决槽位在重挂载后复现；写失败不阻塞继续/放弃。
  }
}

function interruptionSummary(
  { snapshot, hasPartialText = hasInterruptedReplyBody(snapshot.content) }: StreamInterruptionDecision,
  t: ReturnType<typeof useI18n>['t'],
): string {
  const firstToolCall = buildStreamRecoveryMessage(snapshot).toolCalls?.[0];
  // 结果词是徽标写法（英文首字母大写），放进句子中间要小写；中文没有大小写，不变。
  const outcome = t.outcomeWords[
    resolveStreamInterruptionOutcomeKey(snapshot.interruptionReason)
  ].timeline.label.toLowerCase();
  if (!firstToolCall) {
    return (hasPartialText
      ? t.chat.streamInterruptedDecisionPartial
      : t.chat.streamInterruptedDecisionNothingWritten
    ).replace('{outcome}', outcome);
  }
  return (hasPartialText ? t.chat.streamInterruptedDecisionToolPartial : t.chat.streamInterruptedDecision)
    .replace('{outcome}', outcome)
    .replace('{action}', humanizeInterruptedToolAction(firstToolCall, t) || t.chat.unknownTool)
    .replace('{extra}', snapshot.toolCalls.length > 1
      ? interpolatePlural(t.chat.streamInterruptedDecisionExtra, snapshot.toolCalls.length - 1)
      : '');
}

const StreamInterruptionDecisionRow: React.FC<{
  decision: StreamInterruptionDecision;
  sessionId: string | null;
  onResolved: (turnId: string) => void;
}> = ({ decision, sessionId, onResolved }) => {
  const { t } = useI18n();
  const [isContinuing, setIsContinuing] = useState(false);
  const [isAbandoning, setIsAbandoning] = useState(false);
  const summary = interruptionSummary(decision, t);
  const resolve = useCallback((result: 'continued' | 'abandoned') => {
    writeInterruptionDecision(sessionId, decision.snapshot.turnId, result);
    onResolved(decision.snapshot.turnId);
  }, [decision.snapshot.turnId, onResolved, sessionId]);
  const handleContinue = useCallback(async () => {
    if (isContinuing) return;
    setIsContinuing(true);
    try {
      const sent = await decision.onContinue(decision.retryMessage);
      if (sent) resolve('continued');
    } finally {
      setIsContinuing(false);
    }
  }, [decision, isContinuing, resolve]);
  const handleAbandon = useCallback(async () => {
    if (isContinuing || isAbandoning) return;
    setIsAbandoning(true);
    try {
      // 放弃必须走真实取消：恢复后停在 waiting 的 durable run 没有 SSE 流可等，
      // 只有宿主的取消链路（agent:cancel → /api/cancel）能把它终态化、放开同会话新 run。
      // 只写本地水位不清宿主，重启后这个会话就再也起不了新 run。
      const interrupt = useRunControlStore.getState().actions?.interrupt;
      if (!interrupt) throw new Error('RUN_CONTROL_UNAVAILABLE');
      await interrupt();
      // useAgent.cancel 吞异常也不回传成败；成功（HTTP 确认或 SSE agent_cancelled）
      // 都会把任务状态落到 'cancelled'，停在 'cancelling'/'idle' 即失败——给可见反馈。
      if (sessionId && useTaskStore.getState().getSessionState(sessionId).status !== 'cancelled') {
        throw new Error('CANCEL_NOT_SETTLED');
      }
      resolve('abandoned');
    } catch {
      toast.error(t.chat.abandonInterruptedFailed);
    } finally {
      setIsAbandoning(false);
    }
  }, [isAbandoning, isContinuing, resolve, sessionId, t, toast]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || isEditableTarget(event.target) || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      void handleContinue();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [handleContinue]);

  return (
    <div
      className="mx-auto flex min-h-10 w-full max-w-3xl items-center gap-2 rounded-lg border-2 border-badge-warning/60 bg-surface px-3 py-1 text-xs shadow-md dark:shadow-2xl"
      data-testid="stream-interruption-decision"
    >
      <AlertTriangle className="h-4 w-4 shrink-0 text-badge-warning" />
      <span className="min-w-0 flex-1 wrap-anywhere text-zinc-200">{summary}</span>
      <Button
        type="button"
        size="sm"
        variant="primary"
        className="h-7 shrink-0 rounded-md py-1"
        loading={isContinuing}
        onClick={() => void handleContinue()}
      >
        <span className="inline-flex items-center gap-1.5">
          {t.chat.continueInterrupted}
          <kbd className="rounded bg-white/15 px-1 py-px font-mono text-[9px]">Enter</kbd>
        </span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 shrink-0 rounded-md py-1"
        loading={isAbandoning}
        disabled={isContinuing}
        onClick={() => void handleAbandon()}
      >
        {t.chat.abandonInterrupted}
      </Button>
    </div>
  );
};

function priorityOf(request: PermissionRequest): number {
  const editableWriteback = isEditableTool(request.tool);
  const dangerous = !editableWriteback && (
    request.dangerLevel === 'danger'
    || request.type === 'dangerous_command'
    || (request.type === 'command' && isDangerousCommand(request.details.command))
  );
  if (dangerous) return 0;
  if (editableWriteback) return 1;
  return 2;
}

function visibleCandidates(
  pendingPermissionRequest: PermissionRequest | null,
  pendingPermissionSessionId: string | null,
  queuedPermissionRequests: Record<string, PermissionRequest[]>,
  currentSessionId: string | null,
): DecisionSlotCandidate[] {
  const candidates: DecisionSlotCandidate[] = [];
  const seen = new Set<string>();
  let order = 0;

  const add = (request: PermissionRequest, sessionId: string | null) => {
    if (seen.has(request.id)) return;
    seen.add(request.id);
    candidates.push({ request, sessionId, order });
    order += 1;
  };

  const pendingIsVisible = pendingPermissionRequest && (
    !pendingPermissionSessionId
    || !currentSessionId
    || pendingPermissionSessionId === currentSessionId
  );
  if (pendingPermissionRequest && pendingIsVisible) {
    add(pendingPermissionRequest, pendingPermissionSessionId);
  }

  if (currentSessionId && currentSessionId !== GLOBAL_PERMISSION_SESSION_ID) {
    for (const request of queuedPermissionRequests[currentSessionId] ?? []) {
      add(request, currentSessionId);
    }
  }
  for (const request of queuedPermissionRequests[GLOBAL_PERMISSION_SESSION_ID] ?? []) {
    add(request, null);
  }

  return candidates.sort((left, right) => (
    priorityOf(left.request) - priorityOf(right.request)
    || left.order - right.order
  ));
}

interface DecisionSlotProps {
  streamInterruption?: StreamInterruptionDecision | null;
  userQuestion?: UserQuestionRequest | null;
  userQuestionCount?: number;
  planApproval?: PendingPlanApprovalTarget | null;
  onUserQuestionSkipped?: () => void;
}

export function DecisionSlot(props: DecisionSlotProps) {
  return <><LiveDecisionSlot {...props} /><ParkedApprovalCards /></>;
}

function LiveDecisionSlot({
  streamInterruption,
  userQuestion,
  userQuestionCount = userQuestion ? 1 : 0,
  planApproval,
  onUserQuestionSkipped,
}: DecisionSlotProps) {
  const { t, language } = useI18n();
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const isCronRunRecordSession = useSessionStore((state) => {
    if (!state.currentSessionId) return false;
    const kind = state.sessions?.find((session) => session.id === state.currentSessionId)?.origin?.kind;
    return kind === 'cron' || kind === 'heartbeat';
  });
  const sessionMessages = useSessionStore((state) => state.messages);
  const [resolvedTurnId, setResolvedTurnId] = useState<string | null>(null);
  const {
    pendingPermissionRequest,
    pendingPermissionSessionId,
    queuedPermissionRequests = {},
    activeWorkbenchTab,
    workbenchCollapsed,
  } = useAppStore();
  // 定时任务运行记录会话已由首气泡下方的 CronRunSessionStatusBar 原地承接「等你确认 · 批准/拒绝」，
  // 底部不再叠一张重复的 PermissionCard。
  const candidates = isCronRunRecordSession
    ? []
    : visibleCandidates(
      pendingPermissionRequest,
      pendingPermissionSessionId,
      queuedPermissionRequests,
      currentSessionId,
    );
  const [selection, setSelection] = useState<{ chatId: string | null; requestId: string } | null>(null);
  const selected = selection?.chatId === currentSessionId
    ? candidates.find(({ request }) => request.id === selection.requestId)
    : undefined;
  const current = selected ?? candidates[0];
  useEffect(() => {
    if (selection && !selected) setSelection(null);
  }, [selection, selected]);
  const [collapsed, setCollapsed] = useState(false);
  const approvalReveal = useMemberViewStore((state) => state.approvalReveal);
  useEffect(() => {
    if (!approvalReveal) return;
    useMemberViewStore.getState().revealApproval(null);
    const match = candidates.find(({ request, sessionId }) => sessionId === currentSessionId
      && (request.agentId === approvalReveal || request.runId === approvalReveal));
    if (!match) return;
    setSelection({ chatId: currentSessionId, requestId: match.request.id });
    setCollapsed(false);
    document.querySelector<HTMLElement>('[data-testid="decision-slot"]')?.focus();
  }, [approvalReveal, candidates, currentSessionId]);
  const interruptionVisible = streamInterruption
    && resolvedTurnId !== streamInterruption.snapshot.turnId
    && !readInterruptionDecision(currentSessionId, streamInterruption.snapshot.turnId);
  const visibleUserQuestionCount = userQuestion ? Math.max(1, userQuestionCount) : 0;
  const decisionCount = candidates.length
    + visibleUserQuestionCount
    + (planApproval ? 1 : 0)
    + (interruptionVisible ? 1 : 0);
  // Jev 注入扫描 advisory（N-JEV-INJECT-LAYER-MOCK 验收①）：本轮有远端内容被标记时
  // 在权限卡上方加一行提示。纯提示，不参与放行/拒绝判定。
  const showJevAdvisory = current !== undefined && hasCurrentTurnJevInjectionFlag(sessionMessages);
  const requestSignature = [
    ...candidates.map((candidate) => candidate.request.id),
    userQuestion?.id,
    userQuestion ? String(visibleUserQuestionCount) : undefined,
    planApproval?.toolCallId,
    interruptionVisible ? streamInterruption?.snapshot.turnId : undefined,
  ].filter(Boolean).join('|');
  const expand = useCallback(() => setCollapsed(false), []);

  // 子代理行已在提示「暂无进展」时，spawn_agent 的卡住提示让位给行徽标。放在早退之前常驻：
  // 审批放行时刻要跨「有待决卡 / 没有」两种状态持续记录，否则和右栏面板算出的档位会不一致。
  const { rows: agentRows } = useSessionAgentRows(currentSessionId);
  const team = usePanelRecord(currentSessionId, agentRows, t);
  const memberNames = team?.progress.fullNames;
  const tasks = useSessionStore(state => state.sessionTasks);
  const titles = React.useMemo(() => new Map(tasks?.map(task => [task.id, task.subject])), [tasks]);
  const inSession = ({ request, sessionId }: DecisionSlotCandidate) =>
    Boolean(currentSessionId && (request.sessionId ?? sessionId) === currentSessionId);
  const progress = team?.record?.progress;
  const roster = progress?.members;
  // The composer offers these members after @.
  useEffect(() => {
    useTeamReadingStore.setState({ waitingMembers: waitingMembers(roster, language) });
  }, [roster, language]);
  const direction = memberNames && !progress?.waiting && !candidates.length
    ? teamDirection(language, progress?.stallBlockers, memberNames) : undefined;
  const agentRowLevels = useAgentRowStallLevels(agentRows);
  // 行徽标只画在右栏「专家」页签里：页签没打开（或右栏收起）时用户看不到徽标，输入框提示必须留着
  const agentBadgeOnScreen = activeWorkbenchTab === 'experts' && workbenchCollapsed === false;
  // 通知只带工具名，对不上具体哪一行：只有所有在干活的行都已静默才让位（任一行还在推进，说明
  // 静默的那行未必是这次调用对应的，输入框提示留着，宁可多说一句也不能零提示）。
  const workingRows = agentRows.filter((row) => row.status === 'working');
  const agentRowFlagged = agentBadgeOnScreen && workingRows.length > 0 && workingRows.every((row) => {
    const level = agentRowLevels.get(row.key);
    return level === 'quiet' || level === 'long';
  });

  // 任何新请求进入可见队列都自动展开，包括当前卡未换但队尾新增的情况。
  useEffect(() => {
    if (requestSignature) setCollapsed(false);
  }, [requestSignature]);

  // 展开状态的审批/提问/计划确认卡占据底部中央，通知全局 toast 暂时让位（NEO-026）。
  const hasExpandedDecisionCard = decisionCount > 0 && !collapsed;
  useEffect(() => {
    setToastBottomObstruction('decision-slot', hasExpandedDecisionCard);
    return () => {
      setToastBottomObstruction('decision-slot', false);
    };
  }, [hasExpandedDecisionCard]);

  // 挡住这一轮的待决卡在等时隐藏这行：等审批或提问的时间由 host 停表，不算模型卡住。视图里按钮发起的
  // 审批（outsideAgentTurn）不挡这一轮、host 不停表，主轮照样可能想了很久没回答，所以提示行照常挂着。
  // 这行始终挂在同一位置（只切 hidden），待决卡出现/消失时不重挂、不丢已到的提示。
  const blocksTurn = candidates.some((candidate) => candidate.request.outsideAgentTurn !== true)
    || decisionCount > candidates.length;
  const stallLine = <StallNoticeLine direction={direction} hidden={blocksTurn} agentRowFlagged={agentRowFlagged} />;
  if (decisionCount === 0) return <>{stallLine}</>;

  return (<>
    {stallLine}
    <section
      aria-label={t.decisionCard.pendingLabel}
      className="w-full shrink-0 chat-col-pad pb-2"
      tabIndex={-1}
      data-testid="decision-slot"
      data-permission-request-id={current?.request.id}
    >
      {collapsed && (
        <div className="mx-auto flex max-w-3xl justify-end">
          <DecisionCollapsedBar
            label={t.decisionCard.pendingLabel}
            expandLabel={t.decisionCard.expand}
            count={decisionCount}
            onExpand={expand}
            className="w-auto"
            testId="decision-slot-collapsed"
          />
        </div>
      )}
      {current && !collapsed ? (
        <>
          {showJevAdvisory && (
            <div
              className="mx-auto mb-1 flex max-w-3xl items-center gap-1.5 px-1 text-xs text-badge-warning"
              data-testid="jev-injection-advisory"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{t.jevAdvisory.remoteContentFlagged}</span>
            </div>
          )}
          {candidates.length > 1 && (
            <ol
              aria-label={t.decisionCard.pendingLabel}
              className="mx-auto mb-1 flex max-h-20 max-w-3xl flex-wrap gap-1 overflow-y-auto p-1"
            >
              {candidates.map((candidate, index) => {
                const { request } = candidate;
                const active = request.id === current.request.id;
                const target = approvalPreviewBasename(request.details.path);
                const names = inSession(candidate) ? memberNames : undefined;
                const requester = request.agentId && names?.get(request.agentId);
                const task = describeSessionTaskApproval(normalizePermissionRequest(request,
                  inSession(candidate) ? titles : undefined, names), language);
                const action = [requester, task?.title ?? toolUserLabel(request.tool, language)].filter(Boolean).join(' · ');
                const label = `${index + 1}. ${action}${target ? ` · ${target}` : ''}`;
                return (
                  <li key={request.id} className="min-w-0 max-w-full">
                    <Button
                      type="button"
                      size="sm"
                      variant={active ? 'secondary' : 'ghost'}
                      aria-pressed={active}
                      className="max-w-full"
                      title={label}
                      onClick={() => setSelection({ chatId: currentSessionId, requestId: request.id })}
                    >
                      <span className="truncate">{label}</span>
                    </Button>
                  </li>
                );
              })}
            </ol>
          )}
          <PermissionCard
            key={current.request.id}
            memberNames={inSession(current) ? memberNames : undefined}
            taskTitles={inSession(current) ? titles : undefined}
            requestOverride={current.request}
            sessionIdOverride={current.sessionId}
            remainingCount={decisionCount - 1}
            onCollapse={() => setCollapsed(true)}
          />
        </>
      ) : !current && userQuestion ? (
        <UserQuestionCard
          key={userQuestion.id}
          request={userQuestion}
          collapsed={collapsed}
          onCollapse={() => setCollapsed(true)}
          onSkipped={onUserQuestionSkipped}
        />
      ) : !current && planApproval ? (
        <PlanApprovalCard
          target={planApproval}
          collapsed={collapsed}
          onCollapse={() => setCollapsed(true)}
        />
      ) : !current && !userQuestion && !planApproval && streamInterruption && interruptionVisible && !collapsed ? (
        <StreamInterruptionDecisionRow
          decision={streamInterruption}
          sessionId={currentSessionId}
          onResolved={setResolvedTurnId}
        />
      ) : null}
    </section>
  </>);
}
