// ============================================================================
// MemberConversationView - 单个成员/代理的对话页
// ============================================================================
// 从成员条/「本会话的代理」面板点进来，聊天区整块换成这位成员的对话：团长下发给
// 他的任务（用户位气泡）→ 运行中他和团队之间的过程消息 → 他回传的产出。
// N-SUBAGENT-INPUT（09-02 爸拍板）：底部是真输入框（MemberInputBar），Enter 补话 / ⌘Enter 改道
// 与主输入框同手势；顶栏带「停掉这位成员」；已收工的成员只留「回主会话再派」不排队。
// 主 ChatInput 在看成员时整块隐藏（hidden），不再用覆盖层。
// N-L6-AGENTVIEW S3：顶部显式「← 返回主会话」（爸 08-22「没看到返回」）；当前动作
// 置顶高亮；普通代理（非 Team 成员）也能点进来——只展示 agentTree 节点 / Task 上
// 已有的字段（派到的任务 / 最近动作 / 最终输出 / 用量），不另起 live 子 transcript。
// ============================================================================

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Bot, Clock, Square, Wrench, Zap } from 'lucide-react';
import { useSwarmStore } from '../../../stores/swarmStore';
import { useMemberViewStore } from '../../../stores/memberViewStore';
import { useAppStore } from '../../../stores/appStore';
import { Button } from '../../primitives/Button';
import { useTeamReadingStore } from '../../../stores/teamReadingStore';
import { taskTeamScope, useTeamRecord } from '../../../hooks/useTeamRecord';
import { teamMemberModelText } from '../../../utils/teamMemberModel';
import { useDurableSwarmRunDetail } from '../../../hooks/useDurableSwarmRunDetail';
import { useAgentTreeSnapshot } from '../../../hooks/useAgentTreeSnapshot';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { toPlainTaskGoal } from '@shared/utils/plainTaskGoal';
import { delegatedTaskGoal } from '../../../utils/delegatedTaskGoal';
import { toolScreenshotDisplayName } from '../../../utils/toolScreenshotLabel';
import { useI18n, type Language } from '../../../hooks/useI18n';
import { agentNodeLabel, agentRoleLabel, backgroundTaskLabel } from '../../../utils/agentRoleLabel';
import { currentAssignment, hasUnstartedRevision, teamProgress } from '../../../utils/teamProgress';
import { teamWakeCopy } from '@shared/i18n/teamWake';
import { agentOutputAfterFailure, backgroundTaskFailureCopy } from '../../../utils/agentFailureCopy';
import { isStandaloneSpawnTrace } from '../../../utils/agentNodeLifecycle';
import { humanizeToolStep } from '../../../utils/humanizeToolStep';
import { localeForLanguage } from '../../../utils/i18nTime';
import type { SwarmAgentToolStep, ToolStepOutcome, ToolStepStatus } from '@shared/contract';
import type { BashStep } from '@shared/contract/backgroundTask';
import type { Translations } from '../../../i18n';
import {
  describeLastToolFailure,
  describeLastToolStep,
  isAgentNodeTerminalStatus,
  isLastToolFailureVisible,
  isTaskTerminalStatus,
  resolveAgentActivityStepStatus,
  taskActivityIds,
} from '../../../utils/agentActivity';
import { GuiTakeoverDisclosureRows } from '../GuiTakeoverDisclosureRows';
import { Badge } from '../../primitives/Badge';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { keepMarkdownImageLabels } from '../chat/MessageBubble/messageContentParts';
import { MemberOutputMarkdown } from './MemberOutputMarkdown';
import { RoleInitialAvatar } from './RoleInitialAvatar';
import { useSessionMembers } from './SessionMemberBar';
import { MemberInputBar, type MemberInputTarget } from './MemberInputBar';
import { stopSessionAgent } from '../../../utils/stopSessionAgent';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';

/** 轨迹只回看最近这几条：成员视图是「他现在在干嘛」，不是全量审计日志。 */
const RUN_TRAIL_LIMIT = 12;
const LIVE_NODE_STATUSES = new Set(['running', 'running-recovered']);
const LIVE_TASK_STATUSES = new Set(['queued', 'running']);

type StepRender = [ToolStepStatus, { notRun?: boolean; skipped?: boolean } | undefined];

function stepRender(tool: string, outcome: ToolStepOutcome | undefined, working: boolean, endedWithoutCompletion: boolean): StepRender {
  if (outcome === 'notRun') return ['completed', { skipped: true }];
  if (outcome === 'failed') return ['failed', undefined];
  if (outcome || isBashToolName(tool)) return ['completed', undefined];
  return [resolveAgentActivityStepStatus({
    step: { tool, at: 0 }, working, endedWithoutCompletion, activityIds: [],
  }), undefined];
}

function bashStepLabel(
  step: BashStep,
  t: Translations,
  options: { working?: boolean; pendingApproval?: boolean } = {},
): string {
  const status: ToolStepStatus = options.pendingApproval
    ? 'pending-approval'
    : step.failed
      ? 'failed'
      : options.working && !step.notRun && !step.succeeded
        ? 'running'
        : 'completed';
  return humanizeToolStep(
    'Bash',
    { command: step.command, description: step.description },
    t,
    undefined,
    status,
    undefined,
    step.notRun ? { skipped: true } : undefined,
  );
}

/**
 * 每个工具名分成的几段调用（新的在前），一段内结局相同：结局中途变了才另起一段。
 * 只取「最近一次」会让之后读到的另一份文件把前面没读到的那次盖掉；逐次列又会把同一句重复很多遍。
 */
function outcomeRuns(steps: SwarmAgentToolStep[] | undefined): Map<string, Array<ToolStepOutcome | undefined>> {
  const runs = new Map<string, Array<ToolStepOutcome | undefined>>();
  for (const step of steps ?? []) {
    const outcome = step.status;
    const history = runs.get(step.tool) ?? [];
    // undefined（结果未到）也是一段结局，第一段要靠长度判断而不是比较 history[0]
    if (history.length === 0 || history[0] !== outcome) history.unshift(outcome);
    runs.set(step.tool, history);
  }
  return runs;
}

function isBashToolName(tool: string): boolean {
  return tool === 'Bash' || tool === 'bash';
}

type MemberDurationCopy = {
  durationUnderOneSecond: string;
  durationSeconds: string;
  durationMinutes: string;
  durationMinutesSeconds: string;
};

type RunTrailEventCopy = {
  started: string;
  agentAdded: string;
  agentUpdated: string;
  agentCompleted: string;
  agentFailed: string;
  completed: string;
  cancelled: string;
  contextUpdate: string;
  agentMessage: string;
  userMessage: string;
  fallback: string;
  completedCounts: string;
};

function readCompletedStatistics(payload: unknown): { completed: number; failed: number } | null {
  if (!payload || typeof payload !== 'object') return null;
  const stats = (payload as { statistics?: unknown }).statistics;
  if (!stats || typeof stats !== 'object') return null;
  const { completed, failed } = stats as { completed?: unknown; failed?: unknown };
  if (
    typeof completed === 'number' && Number.isFinite(completed)
    && typeof failed === 'number' && Number.isFinite(failed)
  ) {
    return { completed, failed };
  }
  return null;
}

function formatRunTrailEvent(
  event: { eventType: string; payload: unknown },
  copy: RunTrailEventCopy,
): { title: string; detail: string | null } {
  switch (event.eventType) {
    case 'swarm:started':
      return { title: copy.started, detail: null };
    case 'swarm:agent:added':
      return { title: copy.agentAdded, detail: null };
    case 'swarm:agent:updated':
      return { title: copy.agentUpdated, detail: null };
    case 'swarm:agent:completed':
      return { title: copy.agentCompleted, detail: null };
    case 'swarm:agent:failed':
      return { title: copy.agentFailed, detail: null };
    case 'swarm:completed': {
      const stats = readCompletedStatistics(event.payload);
      return {
        title: copy.completed,
        detail: stats ? interpolate(copy.completedCounts, stats) : null,
      };
    }
    case 'swarm:cancelled':
      return { title: copy.cancelled, detail: null };
    case 'swarm:context:update':
      return { title: copy.contextUpdate, detail: null };
    case 'swarm:agent:message':
      return { title: copy.agentMessage, detail: null };
    case 'swarm:user:message':
      return { title: copy.userMessage, detail: null };
    default:
      return { title: copy.fallback, detail: null };
  }
}

function formatMemberDuration(ms: number | null | undefined, copy: MemberDurationCopy): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return copy.durationUnderOneSecond;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) {
    return copy.durationSeconds.replace('{n}', String(totalSeconds));
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (seconds === 0) {
    return copy.durationMinutes.replace('{m}', String(minutes));
  }
  return copy.durationMinutesSeconds
    .replace('{m}', String(minutes))
    .replace('{s}', String(seconds));
}

function resolvePlainElapsed(
  plainTask: { durationMs?: number; createdAt?: number; completedAt?: number; updatedAt?: number; status: string } | undefined,
  plainNode: { createdAt?: number; completedAt?: number } | undefined,
  now: number,
): number | null {
  if (plainTask) {
    if (typeof plainTask.durationMs === 'number' && Number.isFinite(plainTask.durationMs) && plainTask.durationMs > 0) {
      return plainTask.durationMs;
    }
    if (typeof plainTask.createdAt === 'number' && Number.isFinite(plainTask.createdAt) && plainTask.createdAt > 0) {
      const terminal = !LIVE_TASK_STATUSES.has(plainTask.status);
      const endAt = terminal ? (plainTask.completedAt ?? plainTask.updatedAt) : now;
      if (typeof endAt === 'number' && Number.isFinite(endAt)) {
        return endAt - plainTask.createdAt;
      }
    }
  }
  if (plainNode?.createdAt) {
    return (plainNode.completedAt ?? now) - plainNode.createdAt;
  }
  return null;
}

function timeLabel(timestamp: number, language: Language): string {
  return new Intl.DateTimeFormat(localeForLanguage(language), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: language === 'zh' ? 'h23' : 'h12',
  }).format(timestamp);
}

/** 顶部「← 返回主会话」（S3；testid 供 e2e/单测点回主会话）。 */
const BackToMainButton: React.FC<{ label: string }> = ({ label }) => {
  const setViewingMemberId = useMemberViewStore((state) => state.setViewingMemberId);
  return (
    <button /* ds-allow:button: 返回入口是图标+文字的行内小按钮，Button primitive 无此紧凑变体 */
      type="button"
      data-testid="member-view-back"
      onClick={() => setViewingMemberId(null)}
      className="mb-3 flex items-center gap-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200"
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
      {label}
    </button>
  );
};

/** 顶栏「停掉这位成员」：三类通道在 stopSessionAgent（与「专家」面板行级停共用）。 */
const StopMemberButton: React.FC<{
  target: MemberInputTarget;
  sessionId: string | null;
  runId?: string;
}> = ({ target, sessionId, runId }) => {
  const { t } = useI18n();
  const text = t.expert.memberBar;
  const [stopping, setStopping] = useState(false);
  if (!target.live) return null;
  return (
    <button /* ds-allow:button: 顶栏超小文本按钮，与「专家」面板「停止全部」同档 */
      type="button"
      data-testid="member-view-stop"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        void stopSessionAgent(target, sessionId, runId).finally(() => setStopping(false));
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-badge-danger disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Square className="h-3 w-3" aria-hidden />
      {stopping ? text.stopMemberStopping : text.stopMember}
    </button>
  );
};

export const MemberConversationView: React.FC<{ sessionId: string | null }> = ({ sessionId }) => {
  const { t, language } = useI18n();
  const displayTaskText = (value: string) =>
    humanizeInternalText(keepMarkdownImageLabels(value), language === 'en' ? 'en' : 'zh').text;
  const receivedTask = (brief: string | undefined, title: string, delegatedGoal?: string) => {
    if (!brief?.trim() && !delegatedGoal) return t.expert.workRecord.noTask;
    const goal = delegatedGoal ?? toPlainTaskGoal(keepMarkdownImageLabels(brief ?? ''), undefined, language === 'en' ? 'en' : 'zh');
    return <>
      {displayTaskText(title)}
      {goal && goal !== title && (
        <p data-testid="member-dispatched-goal" className="mt-1 text-zinc-400">{displayTaskText(goal)}</p>
      )}
    </>;
  };
  const text = t.expert.workRecord;
  const memberText = t.expert.memberBar;
  const viewingMemberId = useMemberViewStore((state) => state.viewingMemberId);
  const messages = useSwarmStore((state) => state.messages);
  const members = useSessionMembers(sessionId);
  const durableDetail = useDurableSwarmRunDetail(sessionId);
  const activeRunId = useSwarmStore((state) => (state.activeSessionId === sessionId ? state.activeRunId : undefined));
  // 普通代理（非 Team 成员）的两条既有脊柱：agentTree 快照 + delegate_task 后台任务
  const { snapshot } = useAgentTreeSnapshot(sessionId);
  const backgroundTasks = useBackgroundTaskStore((state) => state.tasks);
  // 派活那次工具调用在会话消息里：「收到的任务」只取它收成人话的一句目标
  const sessionMessages = useSessionStore((state) => state.messages);
  // 审批未决时普通代理页的「当前动作」不得谎报完成态（N-APPROVAL-PENDING-STATUS-COPY）
  const pendingPermissionRequest = useAppStore((state) => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore((state) => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore((state) => state.queuedPermissionRequests);
  const providerNames = useAppStore((state) => state.providerDisplayNames);
  const permissionState = useMemo(() => (
    { pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests }
  ), [pendingPermissionRequest, pendingPermissionSessionId, queuedPermissionRequests]);

  const viewingNode = snapshot?.nodes?.find((node) => node.id === viewingMemberId);
  const tracedMember = members.find((item) => item.key === viewingMemberId);
  const standalone = tracedMember && isStandaloneSpawnTrace(tracedMember.key, tracedMember.record?.runId);
  const member = viewingNode?.background && standalone ? undefined : tracedMember;
  const team = taskTeamScope(sessionId, member?.record?.runId);
  const record = useTeamRecord(sessionId, member?.record?.runId, member?.record);
  const last = record?.posts.filter(post => post.memberId === viewingMemberId).at(-1);
  const agent = member?.agent;
  // useSessionMembers 以持久化账本为状态真相源，而 contextSnapshot 只活在 stream 里
  // （账本不落它）。最近动作要的是「他此刻在干嘛」，所以这一项单独从 store 取实时的。
  const liveContextSnapshot = useSwarmStore((state) => (
    viewingMemberId
      ? state.agents.find((item) => item.id === viewingMemberId)?.contextSnapshot
      : undefined
  ));

  // 过程消息只在运行中存在（账本只落任务和产出），取不到就只显示首尾两段
  const memberMessages = useMemo(() => {
    if (!agent) return [];
    const names = new Set([agent.id, agent.name, agent.role].filter(Boolean) as string[]);
    return messages.filter((message) => names.has(message.from) || names.has(message.to));
  }, [messages, agent]);

  // D2 最近动作：contextSnapshot.tools 是执行器每轮真实用过的工具名（去重后最近 6 个），
  // 经 task:progress → agentUpdated 一路活着送到 store。工具名对非程序员没意义，
  // 过一遍聊天流那套 humanizeToolStep；没有 args 时它落到各类目的人话兜底句。
  // 结局（失败 / 未执行）随快照带来：Bash 看 bashSteps 自己的标记，其余工具按 toolSteps 里这个工具名
  // 分成的几段各占一行（结局变了才另起一行，没读到的那次不会被之后读到的那次盖掉）；
  // 只有旧快照没有 toolSteps 时才按工具名回退。已淘汰的结局不从 tools 补回。
  const { recentActions, currentAction } = useMemo(() => {
    const snapshot = liveContextSnapshot ?? agent?.contextSnapshot;
    const memberWorking = member?.status === 'running';
    // 去重后的 tools 会把多条 Bash 折成一个名字；每次 Bash 的 description 随快照带来，
    // 逐条过 humanizeToolStep 的描述过滤（命令样/错语种退通用文案），连续命令才分得清。
    const bashRows = [...(snapshot?.bashSteps ?? [])].reverse().map((step, index) => ({
      key: `Bash-step-${index}`,
      label: bashStepLabel(step, t, { working: memberWorking }),
    }));
    const runs = outcomeRuns(snapshot?.toolSteps);
    const endedWithoutCompletion = member?.status === 'failed' || member?.status === 'cancelled';
    const stepLabel = (tool: string, outcome: ToolStepOutcome | undefined, working: boolean) => {
      const [status, renderContext] = stepRender(tool, outcome, working, endedWithoutCompletion);
      return humanizeToolStep(tool, undefined, t, undefined, status, undefined, renderContext);
    };
    const tools = snapshot?.toolSteps ? [...runs.keys()].slice(-6) : snapshot?.tools ?? [];
    const recentActions = [...tools].reverse().flatMap((tool, index) => {
      if (isBashToolName(tool) && bashRows.length > 0) return bashRows;
      const history = runs.get(tool);
      // 旧快照只有去重工具名，只有置顶项代表当前动作。逐次调用则在任意位置都可能还没收到结果。
      const working = memberWorking && (history !== undefined || index === 0);
      return (history ?? [undefined]).map((outcome, run) => ({
        key: `${tool}-${index}-${run}`,
        label: stepLabel(tool, outcome, working),
      }));
    });
    // 历史按工具首次出现的顺序分组。重复调用同一个工具时，置顶仍取实际最后一次调用。
    const latest = snapshot?.toolSteps?.at(-1);
    const currentAction = !latest
      ? recentActions[0]?.label
      : isBashToolName(latest.tool) && bashRows.length > 0
        ? bashRows[0].label
        : stepLabel(latest.tool, latest.status, memberWorking);
    return { recentActions, currentAction };
  }, [liveContextSnapshot, agent?.contextSnapshot, member?.status, t]);

  // D2 运行轨迹：粗粒度生命周期事件早就落库（SwarmRunEventRecord），此前全仓零消费。
  // 只取这位成员的 + 不挂具体成员的 run 级事件，倒序滚动。
  const runTrail = useMemo(() => {
    const events = durableDetail?.events ?? [];
    return events
      .filter((event) => !event.agentId || event.agentId === agent?.id)
      .slice(-RUN_TRAIL_LIMIT)
      .reverse();
  }, [durableDetail?.events, agent?.id]);

  // ── 普通代理（S3）：agentTree 节点或 delegate_task 后台任务 ──
  const plainNode = member ? undefined : viewingNode;
  const plainTask = useMemo(
    () => (member || plainNode
      ? undefined
      : backgroundTasks.find((task) => task.id === viewingMemberId)),
    [member, plainNode, backgroundTasks, viewingMemberId],
  );

  const isVisible = !((!snapshot && standalone) || (!member && !plainNode && !plainTask));
  const isLive = isVisible && (
    member && agent
      ? member.status === 'running'
      : plainNode
        ? LIVE_NODE_STATUSES.has(plainNode.status)
        : plainTask
          ? LIVE_TASK_STATUSES.has(plainTask.status)
          : false
  );
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isLive) return undefined;
    const timer = window.setInterval(() => {
      setTick((count) => count + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isLive]);

  if (!isVisible) return null;

  const now = Date.now();

    // ── 待命成员（预选配方、还没发第一句话）：没有运行记录，不挂停止/输入条，不谎报「已收工」 ──
    if (member && !agent && member.status === 'standby') {
      // 与成员条 / 「专家」面板行同一口径：渲染时的本地化名（displayName ?? name）
      const standbyName = member.displayName.trim() || member.name;
      const standbyProfession = member.displayProfession?.trim();
      return (
        <div data-testid="member-conversation-view" className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <div className="mx-auto max-w-3xl">
            <BackToMainButton label={text.backToChat} />
          </div>
          <header className="mx-auto flex max-w-3xl items-center gap-3 border-b border-zinc-800 pb-3">
            <RoleInitialAvatar roleId={member.roleId} name={standbyName} icon={member.icon} className="h-8 w-8 text-xs" />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-semibold text-zinc-100">{standbyName}</h2>
              {standbyProfession && standbyProfession !== standbyName && (
                <p className="truncate text-xs text-zinc-400">{standbyProfession}</p>
              )}
            </div>
            <Badge data-testid="member-standby-status" className="border-zinc-700 bg-zinc-800 text-[11px] text-zinc-400">
              {memberText.panel.status.standby}
            </Badge>
          </header>

          <div className="mx-auto max-w-3xl space-y-4 py-4 text-sm">
            <section data-testid="member-dispatched-task">
              <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.receivedTask}</h3>
              <div className="truncate rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">{text.noTask}</div>
            </section>
            <section data-testid="member-final-output">
              <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.output}</h3>
              <div className="truncate rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">{text.noOutput}</div>
            </section>
          </div>
        </div>
        </div>
      );
    }

    // ── 普通代理视图：只展示节点/Task 上已有的字段，不另起 live 子 transcript ──
    if (!member || !agent) {
      const name = plainNode ? agentNodeLabel(plainNode, t.agentRoleLabels)
        : plainTask ? backgroundTaskLabel(plainTask, t) : '';
      const delegatedGoal = plainNode ? undefined : delegatedTaskGoal(sessionMessages, plainTask?.toolCallId);
      // N-APPROVAL-PENDING-STATUS-COPY：审批未决亮「请求…」词形；未确认的文件变更随目标状态展示。
      const plainWorking = plainNode
        ? !isAgentNodeTerminalStatus(plainNode.status)
        : plainTask ? !isTaskTerminalStatus(plainTask.status) : false;
      const plainLastStep = plainNode ? plainNode.lastToolStep : plainTask?.progress?.lastToolStep;
      const activityStatus = resolveAgentActivityStepStatus({
        step: plainLastStep,
        working: plainWorking,
        endedWithoutCompletion: !plainWorking && (plainNode?.status ?? plainTask?.status) !== 'completed',
        activityIds: plainNode ? [plainNode.id] : plainTask ? taskActivityIds(plainTask) : [],
        sessionId,
        permission: permissionState,
      });
      const currentAction = describeLastToolStep(plainLastStep, t, activityStatus);
      // 委派任务的 Bash 步骤逐条一行（任务结束后仍在），描述过同一过滤，缺描述/命令样退通用文案；
      // 审批中 / 执行中 / 执行失败 / 被拒未执行的步骤与 currentAction 同口径，不写成「运行了」。
      const plainBashSteps = plainNode?.bashSteps ?? plainTask?.progress?.bashSteps ?? [];
      const stepRows = plainBashSteps.map((step, index) => {
        // 没有 callId 的旧记录：当前步骤本身也是没有 callId 的 Bash 时，列表末项才是它；
        // 别的工具在等批准时，不把请求词形串到这条旧命令上。
        const isCurrentBashStep = step.callId
          ? step.callId === plainLastStep?.callId
          : !plainLastStep?.callId && isBashToolName(plainLastStep?.tool ?? '') && index === plainBashSteps.length - 1;
        return {
          key: `step-${index}`,
          label: bashStepLabel(step, t, {
            working: plainWorking,
            pendingApproval: activityStatus === 'pending-approval' && isCurrentBashStep && !step.notRun && !step.succeeded,
          }),
        };
      });

    // summary 是 240 字单行（侧栏/账本用）；成员页优先读保留换行的完整结果，围栏代码块才能成立
    const taskResultMarkdown = plainTask?.metadata?.resultMarkdown;
    // 节点进度会缩短路径和文本。已完成的后台代理应使用账本中保留原始地址的产出。
    const completedTraceOutput = tracedMember?.status === 'completed' ? tracedMember.agent?.finalOutput : undefined;
    const nodeOutput = plainNode && (plainNode.status === 'failed' || plainNode.status === 'cancelled')
      ? agentOutputAfterFailure(plainNode, t, tracedMember?.agent?.finalOutput)
      : completedTraceOutput || plainNode?.progress;
    const directoryRefusal = plainTask?.failure?.verdict === 'directory_no_project'
      ? backgroundTaskFailureCopy(plainTask, t)
      : undefined;
    const finalOutput = directoryRefusal ?? nodeOutput
      ?? (typeof taskResultMarkdown === 'string' && taskResultMarkdown ? taskResultMarkdown : plainTask?.summary)
      ?? '';
    const outputRefs = plainTask?.outputRefs ?? [];
    // 终态工具失败出路（N-MEDIA-GEN-MUSIC-FALLBACK-FU1）：只在任务收尾后亮，运行中不亮
    const toolFailure = isLastToolFailureVisible(plainTask?.status)
      ? describeLastToolFailure(plainTask?.progress?.lastToolFailure, t)
      : undefined;
    const tokens = plainNode?.budgetSummary.tokensUsed;
    const toolCalls = plainNode ? plainNode.budgetSummary.toolCalls : plainTask?.progress?.toolSteps;
    const cost = plainNode?.budgetSummary.costUsd;
    const elapsed = resolvePlainElapsed(plainTask, plainNode, now);
    const durationText = formatMemberDuration(elapsed, text);

    const plainTarget: MemberInputTarget = plainNode
      ? { key: plainNode.id, kind: 'agent', name: plainNode.role, displayName: name, live: LIVE_NODE_STATUSES.has(plainNode.status) }
      : { key: plainTask?.id ?? viewingMemberId ?? '', kind: 'task', name: plainTask?.title ?? '', displayName: name, live: LIVE_TASK_STATUSES.has(plainTask?.status ?? '') };

    return (
      <div data-testid="member-conversation-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl">
          <BackToMainButton label={text.backToChat} />
        </div>
        <header className="mx-auto flex max-w-3xl items-center gap-3 border-b border-zinc-800 pb-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-800 text-zinc-400">
            <Bot className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-zinc-100">{name}</h2>
          </div>
          <StopMemberButton target={plainTarget} sessionId={sessionId} runId={activeRunId} />
        </header>

        <div className="mx-auto max-w-3xl space-y-4 py-4 text-sm">
          <GuiTakeoverDisclosureRows disclosures={plainNode?.guiDisclosures ?? plainTask?.progress?.guiDisclosures} />
          {/* 当前动作置顶高亮（S3）；没有真实工具步时不编造活动。 */}
          {currentAction && !directoryRefusal && (
            <section data-testid="member-current-action">
              <div className="rounded-lg border border-badge-accent/40 bg-violet-500/10 px-3 py-2 text-xs text-zinc-200">
                {currentAction}
              </div>
            </section>
          )}

          {stepRows.length > 0 && (
            <section data-testid="member-bash-steps">
              <h3 className="mb-1 text-xs font-medium text-zinc-400">{memberText.recentActions}</h3>
              <ol className="space-y-1">
                {stepRows.map((row) => (
                  <li key={row.key} data-testid="member-bash-step" className="rounded-lg bg-zinc-950/60 py-1.5 pl-3 pr-3 text-xs text-zinc-300">{row.label}</li>
                ))}
              </ol>
            </section>
          )}

          <section data-testid="member-dispatched-task">
            <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.receivedTask}</h3>
            <div className="rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">
              {plainNode ? receivedTask(plainNode.task, name)
                : receivedTask(plainTask?.title, plainTask?.title ?? '', delegatedGoal)}
            </div>
          </section>

          {toolFailure && (
            <section data-testid="member-tool-failure">
              <div className="rounded-lg border border-badge-danger/40 bg-red-500/10 px-3 py-2 text-xs leading-relaxed">
                <div className="text-badge-danger">{toolFailure.summary}</div>
                {toolFailure.detail && <div className="mt-0.5 text-zinc-300">{toolFailure.detail}</div>}
              </div>
            </section>
          )}

          <section data-testid="member-final-output">
            {!directoryRefusal && <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.output}</h3>}
            <div className="rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">
              <MemberOutputMarkdown output={finalOutput} fallback={text.noOutput} />
              {outputRefs.length > 0 && (
                <ul className="mt-2 space-y-0.5">
                  {outputRefs.map((ref) => (
                    <li key={ref.id} data-testid="member-output-ref" className="truncate text-[11px] text-zinc-400">
                      {toolScreenshotDisplayName(ref.label ?? ref.path, t.deliveryExperience, language) ?? ref.label
                        ?? (ref.path?.split(/[\\/]/).pop() || t.workbenchTabs.overviewUnnamedOutput)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section data-testid="member-usage" className="flex items-center gap-3 text-[11px] text-zinc-500">
            {typeof toolCalls === 'number' && (
              <span className="inline-flex items-center gap-1">
                <Wrench className="h-3.5 w-3.5" />{interpolatePlural(text.tools, toolCalls)}
              </span>
            )}
            {durationText && (
              <span data-testid="member-usage-duration" className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" aria-hidden />{durationText}
              </span>
            )}
            {typeof tokens === 'number' && (
              <span className="inline-flex items-center gap-1"><Zap className="h-3.5 w-3.5" />{tokens}</span>
            )}
            {typeof cost === 'number' && <span>${cost.toFixed(4)}</span>}
          </section>
        </div>
      </div>
      {!directoryRefusal && <MemberInputBar sessionId={sessionId} runId={activeRunId} member={plainTarget} />}
      </div>
    );
  }

  const tokens = (agent.tokenUsage?.input ?? 0) + (agent.tokenUsage?.output ?? 0);
  const elapsed = agent.startTime ? (agent.endTime ?? now) - agent.startTime : null;
  const durationText = formatMemberDuration(elapsed, text);

  const isTerminal = member.status === 'completed' || member.status === 'failed' || member.status === 'cancelled';

  // 专家团成员：投递要带 swarm run id（宿主 swarm:send-user-message 按 run 作用域解析）
  const memberRunId = durableDetail?.run.id ?? activeRunId;
  const roleId = member.roleId.trim();
  const roleLabel = agentRoleLabel(roleId, t.agentRoleLabels);
  const displayName = member.displayName.trim() === roleId ? roleLabel : member.displayName;
  const entry = record?.progress.members?.find(item => item.memberId === member.key);
  const explicitName = entry?.explicitName?.trim();
  const assignment = currentAssignment(record?.posts, member.key);
  // A one-off member keeps the name clicked on the panel. The role behind it is not a second name.
  const oneOffName = entry?.divisionDuty && teamProgress([], '', [], t, record?.progress.members).fullNames.get(member.key);
  const title = oneOffName || explicitName || member.displayProfession || displayName;
  const subtitle = explicitName ? roleLabel : (member.profession ? displayName : roleLabel);
  const showSubtitle = !oneOffName && subtitle && subtitle !== title
    && (Boolean(explicitName) || member.profession || (subtitle !== roleId && subtitle !== t.agentRoleLabels.assistant));
  const memberTarget: MemberInputTarget = {
    key: member.key,
    kind: 'expert',
    // Raw value sent over IPC and persisted as memberName (unchanged from main).
    name: member.profession || member.name,
    displayName: title,
    live: member.status === 'running',
    // The host never resumes reviewed one-off work.
    resumable: member.status === 'completed' && Boolean(memberRunId) && !entry?.divisionDuty,
  };

  return (
    <div data-testid="member-conversation-view" className="flex min-h-0 flex-1 flex-col">
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto max-w-3xl">
        <BackToMainButton label={text.backToChat} />
      </div>
      <header className="mx-auto flex max-w-3xl items-center gap-3 border-b border-zinc-800 pb-3">
        <RoleInitialAvatar roleId={member.roleId} name={oneOffName || displayName} className="h-8 w-8 text-xs" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-zinc-100">{title}</h2>
          {showSubtitle && <p className="truncate text-xs text-zinc-400">{subtitle}</p>}
        </div>
        <StopMemberButton target={memberTarget} sessionId={sessionId} runId={memberRunId} />
      </header>

      <div className="mx-auto max-w-3xl space-y-4 py-4 text-sm">
        {team && <section className="text-xs leading-6 text-zinc-300">
          <p>{t.expert.teamRecord.duty} · {title}</p>
          {assignment && <p data-testid="member-new-assignment">{interpolate(t.expert.teamRecord.newDuty, { assignment })}</p>}
          {hasUnstartedRevision(record?.progress.members, member.key, member.record?.status) && <p>{teamWakeCopy[language].received}</p>}
          {member.record && <p>{t.expert.teamRecord.activity} · {t.expert.teamRecord.states[member.record.status]}</p>}
          <p>{t.expert.teamRecord.last} · {last ? t.expert.teamRecord.kinds[last.kind] + ' · ' + last.seq : t.expert.teamRecord.none}</p>
          {record && <p>{teamMemberModelText(record.models, member.key, member.record?.status, t, language, providerNames)}</p>}
          {record && last && <Button size="sm" variant="secondary" onClick={() => {
            useTeamReadingStore.getState().jump(record.key, last.seq);
            useAppStore.getState().openWorkbenchTab('experts', { source: 'user' });
          }}>{t.expert.teamRecord.original} {last.seq}</Button>}
        </section>}
        <GuiTakeoverDisclosureRows disclosures={liveContextSnapshot?.guiDisclosures
          ?? agent.contextSnapshot?.guiDisclosures
          ?? snapshot?.nodes?.find((node) => node.id === viewingMemberId)?.guiDisclosures} />
        {/* 当前动作置顶高亮（S3）：最近一条动作 = 他此刻在干嘛 */}
        {!team && currentAction && (
          <section data-testid="member-current-action">
            <div className="rounded-lg border border-badge-accent/40 bg-violet-500/10 px-3 py-2 text-xs text-zinc-200">
              {currentAction}
            </div>
          </section>
        )}

        {/* Task Team rows are metadata only, so hide empty placeholders there, never delivered text. */}
        {(!team || agent.dispatchedTask) && <section data-testid="member-dispatched-task">
          <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.receivedTask}</h3>
          <div className="rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">
            {receivedTask(agent.dispatchedTask, title)}
          </div>
        </section>}

        {/* 过程可见（D2）：不再是「下发任务 → 黑箱 → 终局产出」，中间这段能滚动看见 */}
        {!team && (recentActions.length > 0 || !isTerminal) && (
          <section data-testid="member-recent-actions">
            <h3 className="mb-1 text-xs font-medium text-zinc-400">{memberText.recentActions}</h3>
            {recentActions.length === 0 ? (
              <p className="text-xs text-zinc-500">{memberText.noRecentActions}</p>
            ) : (
              <ul className="space-y-1">
                {recentActions.map((action) => (
                  <li
                    key={action.key}
                    data-testid="member-recent-action"
                    className="truncate rounded-md bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-300"
                  >
                    {action.label}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {!team && runTrail.length > 0 && (
          <section data-testid="member-run-trail">
            <h3 className="mb-1 text-xs font-medium text-zinc-400">{memberText.runTrail}</h3>
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {runTrail.map((event) => {
                const { title: rowTitle, detail: rowDetail } = formatRunTrailEvent(event, memberText.runTrailEvents);
                return (
                  <li
                    key={event.id}
                    data-testid="member-run-trail-event"
                    className="rounded-md bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-400"
                  >
                    <span className="mr-2 font-mono text-[10px] text-zinc-500">{timeLabel(event.timestamp, language)}</span>
                    <span className="text-zinc-300">{rowTitle}</span>
                    {rowDetail && (
                      <p className="mt-0.5 truncate text-[11px] text-zinc-500">{rowDetail}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {!team && memberMessages.length > 0 && (
          <section data-testid="member-process-messages">
            <h3 className="mb-1 text-xs font-medium text-zinc-400">{memberText.processMessages}</h3>
            <ul className="space-y-1.5">
              {memberMessages.map((message) => (
                <li key={message.id} className="rounded-lg bg-zinc-950/40 px-3 py-2 text-xs leading-relaxed text-zinc-400">
                  <span className="text-zinc-500">{message.from} → {message.to}</span>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-zinc-300">{message.content}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(!team || agent.finalOutput) && <section data-testid="member-final-output">
          <h3 className="mb-1 text-xs font-medium text-zinc-400">{text.output}</h3>
          <div className="rounded-lg bg-zinc-950/60 px-3 py-2 text-xs leading-relaxed text-zinc-300">
            <MemberOutputMarkdown output={agent.finalOutput} fallback={text.noOutput} />
          </div>
        </section>}

        <section data-testid="member-usage" className="flex items-center gap-3 text-[11px] text-zinc-500">
          <span className="inline-flex items-center gap-1"><Wrench className="h-3.5 w-3.5" />{interpolatePlural(text.tools, agent.toolCalls ?? 0)}</span>
          {durationText && (
            <span data-testid="member-usage-duration" className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden />{durationText}
            </span>
          )}
          <span className="inline-flex items-center gap-1"><Zap className="h-3.5 w-3.5" />{tokens}</span>
          <span>${(agent.cost ?? 0).toFixed(4)}</span>
        </section>
      </div>
    </div>
    <MemberInputBar sessionId={sessionId} runId={memberRunId} member={memberTarget} />
    </div>
  );
};
