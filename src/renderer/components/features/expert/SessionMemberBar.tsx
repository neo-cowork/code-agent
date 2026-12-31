import { resolveUnattendedRunIdentity } from '@shared/unattendedRunIdentity';
// ============================================================================
// SessionMemberBar - 输入框正上方的折叠 chip（N-L6-AGENTVIEW S1）
// ============================================================================
// 两种数据源，同一条：
//   1) 预选：用户在「＋ → 团队」选了配方但还没发第一句话 —— 灰态名单，让他先知道
//      这个团队由谁组成（WorkBuddy 不做这一步，只在真 spawn 后才铺；我们多给一层可预期性）
//   2) 运行时：会话真的跑起来了（持久化账本/API 回灌）—— 带状态
// 08-22 拍板：常态只渲染一条折叠 chip「N 个代理工作中 · 当前一句」+ 尾部「合没合」
// 总账 +「›」，不再有 pill 展开态；点 chip 直达右侧「专家」一级页签，
// 停止全部 / token / 成员 pill 都留在原专家内容面板。
// ============================================================================

import React, { useMemo, useState } from 'react';
import { Bot, X } from 'lucide-react';
import { useAppStore } from '../../../stores/appStore';
import { useComposerStore } from '../../../stores/composerStore';
import { useTeamRecipeStore } from '../../../stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../stores/agentRegistryStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useI18n } from '../../../hooks/useI18n';
import { useLocalizeRole } from '../../../hooks/useLocalizeRole';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import type { SwarmAgentState } from '@shared/contract/swarm';
import type { SwarmRunAgentRecord } from '@shared/contract/swarmTrace';
import { BACKGROUND_TASK_WRITE_UNCONFIRMED } from '@shared/constants';
import { isAgentFailureCode } from '@shared/contract/agentFailure';
import { readPersistedTeamLead, teamRecipeMemberKey } from '@shared/contract/teamRecipe';
import { useSwarmStore } from '../../../stores/swarmStore';
import { RoleInitialAvatar } from './RoleInitialAvatar';
import { usePanelRecord, usePendingTeamLaunch } from '../../../hooks/useTeamRecord';
import { useDurableSwarmRunDetail } from '../../../hooks/useDurableSwarmRunDetail';
import { useSessionAgentRows } from '../../../hooks/useSessionAgentRows';
import { deriveAgentMergeState } from '../../../utils/agentMergeState';
import { memberProgressAnchor } from '../../../utils/memberProgressAnchor';
import type { AgentRow } from '../../../utils/agentRows';

/** 打开右侧「专家」一级页签。 */
function openSessionAgentsPanel(): void {
  useAppStore.getState().openWorkbenchTab('experts', { source: 'user' });
}

export function swarmRunAgentRecordToState(record: SwarmRunAgentRecord): SwarmAgentState {
  return {
    id: record.agentId,
    name: record.name,
    role: record.role,
    status: record.status,
    startTime: record.startTime ?? undefined,
    endTime: record.endTime ?? undefined,
    iterations: 0,
    tokenUsage: { input: record.tokensIn, output: record.tokensOut },
    toolCalls: record.toolCalls,
    error: record.error ?? undefined,
    cost: record.costUsd,
    dispatchedTask: record.dispatchedTask,
    finalOutput: record.finalOutput,
    filesChanged: record.filesChanged,
  };
}

/** 一颗 pill 要渲染的东西；standby=预选待命（没有状态徽标） */
export interface MemberPill {
  key: string;
  roleId: string;
  /** Raw (stored) name/profession: send/store/compare with these only. */
  name: string;
  profession?: string;
  /** Render-time localized copies of name/profession (English UI: pinyin + English profession). Display only. */
  displayName: string;
  displayProfession?: string;
  /** 角色 lucide 图标名（与 profession 同取自 agentRegistry entries）：头像 asset → icon → 首字 三级回落的中间档 */
  icon?: string;
  status: 'standby' | 'running' | 'completed' | 'failed' | 'cancelled';
  isLead: boolean;
  /** standby 成员的排除键（member 的 id ?? roleId；lead 用 roleId），× 掉时写进 composerStore */
  standbyKey?: string;
  filesChanged?: string[];
  /** 最近可见进展的活锚点（contextSnapshot.lastUpdated，只从活源取；见 memberProgressAnchor）。 */
  lastActivityAt?: number;
  agent?: SwarmAgentState;
  record?: SwarmRunAgentRecord;
}

function pillStatusOf(status: SwarmAgentState['status']): MemberPill['status'] {
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return 'running';
}

/**
 * 本会话的团队成员（持久化账本/API > 预选配方名单）。
 * 成员条和成员对话页共用同一份解析，避免两处各抄一遍口径。
 */
export function useSessionMembers(sessionId: string | null): MemberPill[] {
  const selectedTeamRecipeId = useComposerStore((state) => state.selectedTeamRecipeId);
  const standbyExcludedMemberKeys = useComposerStore((state) => state.standbyExcludedMemberKeys);
  const recipes = useTeamRecipeStore((state) => state.recipes);
  const agentEntries = useAgentRegistryStore((state) => state.entries);
  const teamLeadRoleId = useSessionStore((state) => {
    const session = state.sessions.find((item) => item.id === sessionId);
    return readPersistedTeamLead(session?.metadata)?.roleId ?? null;
  });
  const durableDetail = useDurableSwarmRunDetail(sessionId);
  // 活锚点来源（只读订阅，不改 store）：同 id 的流状态带 contextSnapshot.lastUpdated，
  // 账本记录里没有——成员在干活时它随真实进展前进（r4：startTime 不是进展）。
  const liveAgents = useSwarmStore((state) => state.agents);
  const liveAgentById = useMemo(() => new Map(liveAgents.map((agent) => [agent.id, agent])), [liveAgents]);
  // 账本必须自证属于本会话再采信。原先靠「至少 2 个成员」间接挡住外会话的 run
  // （单 agent 的陈旧 run 挤进来会把别人的成员画到这条上，e2e 实测过：
  // swarm-chain 的 e2e-scout 出现在 workbench-overview 新建的会话里）。
  // 单发后台 agent 也要进成员条，数量门槛就挡不住了 —— 改用 sessionId 硬校验，
  // 既放行单发，又把跨会话泄漏堵死在数据自证这一层。
  const persistedAgents = durableDetail?.agents.length
    && durableDetail.run.sessionId === sessionId
    ? durableDetail.agents
    : [];

  const professionOf = useMemo(() => {
    const map = new Map(agentEntries.map((entry) => [entry.id, entry.profession]));
    return (roleId: string) => map.get(roleId);
  }, [agentEntries]);

  // 与 professionOf 同源：角色 icon（lucide 名）供成员条头像三级回落的中间档
  const iconOf = useMemo(() => {
    const map = new Map(agentEntries.map((entry) => [entry.id, entry.icon]));
    return (roleId: string) => map.get(roleId);
  }, [agentEntries]);

  const localizeRole = useLocalizeRole();
  const pills = useMemo<MemberPill[]>(() => {
    const fromAgents = (list: SwarmAgentState[], records?: SwarmRunAgentRecord[]) => list.map((agent, index) => {
      const roleId = agent.role || agent.id;
      const name = agent.name || roleId;
      const profession = professionOf(roleId);
      const shown = localizeRole(roleId, { name, profession });
      const liveAgent = liveAgentById.get(agent.id);
      const mergedAgent: SwarmAgentState = liveAgent && (liveAgent.worktreePath || liveAgent.worktreeBranch || liveAgent.parentWorktreePath)
        ? {
            ...agent,
            worktreePath: agent.worktreePath ?? liveAgent.worktreePath,
            worktreeBranch: agent.worktreeBranch ?? liveAgent.worktreeBranch,
            parentWorktreePath: agent.parentWorktreePath ?? liveAgent.parentWorktreePath,
          }
        : agent;
      return {
        key: agent.id,
        roleId,
        name,
        profession,
        displayName: shown.name,
        displayProfession: shown.profession,
        icon: iconOf(roleId),
        status: pillStatusOf(agent.status),
        isLead: roleId === teamLeadRoleId,
        filesChanged: agent.filesChanged,
        lastActivityAt: memberProgressAnchor(agent, liveAgent),
        agent: mergedAgent,
        record: records?.[index],
      } satisfies MemberPill;
    });

    if (persistedAgents.length > 0) return fromAgents(persistedAgents.map(swarmRunAgentRecordToState), persistedAgents);

    // 预选：还没跑，只铺名单（× 掉的成员按 standbyExcludedMemberKeys 过滤，
    // 发送启动时同一份排除会传给 host，显示口径 = 实际起团口径）
    const recipe = selectedTeamRecipeId ? recipes.find((item) => item.id === selectedTeamRecipeId) : undefined;
    if (!recipe) return [];
    const standbyEntries = [
      ...(recipe.lead ? [{ roleId: recipe.lead.roleId, standbyKey: recipe.lead.roleId }] : []),
      ...recipe.members.map((member) => ({ roleId: member.roleId, standbyKey: teamRecipeMemberKey(member) })),
    ].map((entry, index) => ({ ...entry, index }));
    return standbyEntries
      .filter((entry) => !standbyExcludedMemberKeys.includes(entry.standbyKey))
      .map((entry) => {
        const profession = professionOf(entry.roleId);
        const shown = localizeRole(entry.roleId, { name: entry.roleId, profession });
        return {
          key: `${entry.roleId}-${entry.index}`,
          roleId: entry.roleId,
          name: entry.roleId,
          profession,
          displayName: shown.name,
          displayProfession: shown.profession,
          icon: iconOf(entry.roleId),
          status: 'standby' as const,
          isLead: entry.roleId === teamLeadRoleId,
          standbyKey: entry.standbyKey,
        };
      });
  }, [persistedAgents, liveAgentById, selectedTeamRecipeId, standbyExcludedMemberKeys, recipes, professionOf, iconOf, teamLeadRoleId, localizeRole]);

  return pills;
}

/** chip 左侧头像叠：专家用角色头像三级回落，普通代理/后台任务一律 lucide Bot（08-22 拍板）。 */
const ChipAvatar: React.FC<{ row: AgentRow; name?: string }> = ({ row, name }) => {
  if (row.kind === 'expert') {
    return (
      <RoleInitialAvatar
        roleId={row.roleId ?? row.name}
        name={name ?? row.displayName ?? row.name}
        icon={row.icon}
        className="h-4 w-4 border border-zinc-900 text-[8px]"
      />
    );
  }
  return (
    <span className="flex h-4 w-4 items-center justify-center rounded-full border border-zinc-900 bg-zinc-800 text-zinc-400">
      <Bot className="h-2.5 w-2.5" aria-hidden />
    </span>
  );
};

function mixedOutcomeSummary(rows: AgentRow[], t: ReturnType<typeof useI18n>['t']) {
  const text = t.expert.memberBar;
  const counts = new Map<string, number>();

  for (const row of rows) {
    const label = row.hold === 'approval' ? t.taskStatusPanels.runWorkbench.statusWaitingApproval
      : row.task?.kind === 'cron' && row.task.metadata?.cronStatus === 'incomplete' ? t.cronCenter.incompleteBadge
      : row.outcomeKey ? t.outcomeWords[row.outcomeKey].badge.label : text.panel.status[row.status];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  if (counts.size < 2) return null;
  const parts = Array.from(counts, ([label, count]) =>
    interpolate(text.collapsedOutcomeCount, { count, status: label }));
  const summary = interpolatePlural(text.collapsedOutcome, rows.length).replace('{status}', parts.join(' · '));
  const reason = rows.find((row) => row.outcomeKey === 'delete-incomplete' && row.failureReason)?.failureReason;
  return reason
    ? t.chat.delegationReceipt.failureDetail.replace('{status}', summary).replace('{reason}', reason)
    : summary;
}

function formatTeamChipSummary(
  team: NonNullable<ReturnType<typeof usePanelRecord>>,
  t: ReturnType<typeof useI18n>['t'],
): { summary: string; actionLabel: string } {
  const chip = t.expert.memberBar.teamChip;
  const total = team.progress.all.length;
  const delivered = team.progress.all.filter((item) => item.done).length;
  const nonLeadMembers = team.progress.members.filter((row) => !row.isLead);
  let awaitingApproval = 0;
  let executing = 0;
  let waiting = 0;
  let failed = 0;
  let cancelled = 0;
  for (const row of nonLeadMembers) {
    const status = row.member?.record?.status;
    if (row.hold) {
      awaitingApproval++;
    } else if (status === 'running') {
      executing++;
    } else if (status === 'pending' || status === 'ready') {
      waiting++;
    } else if (status === 'failed') {
      failed++;
    } else if (status === 'cancelled') {
      cancelled++;
    }
  }

  const parts: string[] = [];
  const active = executing > 0 || waiting > 0 || awaitingApproval > 0;
  if (total > 0) {
    if (!active && delivered === total && failed === 0 && cancelled === 0) {
      parts.push(interpolate(chip.allDelivered, { total }));
    } else {
      parts.push(interpolate(chip.deliveredRatio, { done: delivered, total }));
    }
  }
  if (awaitingApproval > 0) parts.push(interpolate(chip.awaitingApproval, { count: awaitingApproval }));
  if (executing > 0) parts.push(interpolate(chip.executing, { count: executing }));
  if (waiting > 0) parts.push(interpolate(chip.waiting, { count: waiting }));
  if (failed > 0) parts.push(interpolate(chip.failed, { count: failed }));
  if (cancelled > 0) parts.push(interpolate(chip.cancelled, { count: cancelled }));

  return {
    summary: parts.length > 0 ? parts.join(' · ') : team.progress.summary,
    actionLabel: !active && delivered > 0 ? chip.viewDeliverables : chip.viewTeam,
  };
}

export const SessionMemberBar: React.FC<{ sessionId: string | null }> = ({ sessionId }) => {
  const { t } = useI18n();
  const text = t.expert.memberBar;
  const { rows, conflicts } = useSessionAgentRows(sessionId);
  const team = usePanelRecord(sessionId, rows, t);
  const launch = usePendingTeamLaunch(sessionId);
  // 定时任务运行记录会话（origin cron/heartbeat 且带 origin.id → CronRunSessionStatusBar 已挂载）：
  // 终态下的「1 个代理 · 完成/失败」与第一条气泡下的运行状态行重复，且带内部术语，隐藏 chip；
  // 若确实还有超出主运行的后台代理仍在工作/等待，保留 chip。普通会话不改动。
  const hasCronRunStatusLine = useSessionStore((state) => {
    if (!sessionId) return false;
    const session = state.sessions?.find((item) => item.id === sessionId);
    return resolveUnattendedRunIdentity(session) !== null;
  });


  const [dismissedSignature, setDismissedSignature] = useState<string | null>(null);

  const standby = rows.length > 0 && rows.every((row) => row.status === 'standby');
  const working = rows.filter((row) => row.status === 'working');
  const waiting = rows.filter((row) => row.status === 'waiting');
  const failed = rows.filter((row) => row.status === 'failed');
  const cancelled = rows.filter((row) => row.status === 'cancelled');
  const allCancelled = rows.length > 0
    && cancelled.length === rows.length
    && working.length === 0
    && waiting.length === 0
    && failed.length === 0
    && !launch;
  const cancelledSignature = allCancelled
    ? rows.map((row) => `${row.key}:${row.status}`).join(',')
    : null;
  const mergeState = standby ? null : deriveAgentMergeState(rows, conflicts);

  if (rows.length === 0 && !launch) return null;
  if (hasCronRunStatusLine && working.length === 0 && waiting.length === 0) return null;
  if (allCancelled && cancelledSignature && dismissedSignature === cancelledSignature) return null;

  // 「N 个代理工作中 · 名字」。名字说明谁在干活；工具步人话不进折叠条。
  const firstWorking = working[0];
  const outcomeRow = firstWorking ?? waiting[0] ?? failed[0] ?? cancelled[0] ?? rows.find((row) => row.status === 'done');
  const outcome = outcomeRow?.outcomeKey;
  const failedCodeOf = (row: AgentRow) => row.failureCode
    ?? (isAgentFailureCode(row.task?.failure?.reason) ? row.task.failure.reason : undefined);
  const failedCodes = failed.map(failedCodeOf);
  const sharedFailedCode = failedCodes.length > 0 && failedCodes.every((code) => code && code === failedCodes[0])
    ? failedCodes[0]
    : undefined;
  const collapsedFailedReasonEntry = outcomeRow?.status === 'failed' && outcome !== 'delete-incomplete'
    && sharedFailedCode && sharedFailedCode in text.collapsedFailedReason
    ? text.collapsedFailedReason[sharedFailedCode as keyof typeof text.collapsedFailedReason]
    : undefined;
  const outcomeSummary = outcome
    ? interpolatePlural(text.collapsedOutcome, rows.filter((row) => row.outcomeKey
      ? row.outcomeKey === outcome
      : text.panel.status[row.status] === t.outcomeWords[outcome].badge.label).length)
      .replace('{status}', t.outcomeWords[outcome].badge.label)
    : null;
  const allUnconfirmedWrites = failed.length > 0
    && failed.every((row) => row.task?.failure?.reason === BACKGROUND_TASK_WRITE_UNCONFIRMED);
  const summary = standby
    ? interpolatePlural(text.collapsedStandby, rows.length)
    : collapsedFailedReasonEntry
      ? `${interpolatePlural(collapsedFailedReasonEntry, failed.length)} · ${failed[0].displayName ?? failed[0].name}`
      : outcomeSummary
        ? `${outcomeSummary} · ${outcomeRow ? outcomeRow.displayName ?? outcomeRow.name : ''}`
        : firstWorking
          ? `${interpolatePlural(text.collapsedWorking, working.length)} · ${firstWorking.displayName ?? firstWorking.name}`
          : waiting.length > 0
            ? interpolatePlural(text.collapsedWaiting, waiting.length)
            : failed.length > 0
              ? `${
                  allUnconfirmedWrites
                    ? interpolatePlural(text.collapsedOutcome, failed.length).replace('{status}', t.chat.delegationReceipt.unconfirmed)
                    : interpolatePlural(text.collapsedFailed, failed.length)
                } · ${failed[0].displayName ?? failed[0].name}`
              : cancelled.length > 0
                ? `${interpolatePlural(text.collapsedCancelled, cancelled.length)} · ${cancelled[0].displayName ?? cancelled[0].name}`
                : interpolatePlural(text.collapsedDone, rows.length);
  const mixed = !firstWorking && !waiting.length && !team?.record
    ? mixedOutcomeSummary([...failed, ...cancelled, ...rows.filter((row) => row.status === 'done')], t)
    : null;
  const teamChip = team?.record ? formatTeamChipSummary(team, t) : null;
  const visibleSummary = rows.length === 0 ? t.expert.teamRecord.approval + ' · ' + t.decisionCard.swarm.title
    : teamChip ? teamChip.summary : mixed ?? (outcome === 'delete-incomplete' && outcomeRow?.failureReason
    ? t.chat.delegationReceipt.failureDetail.replace('{status}', outcomeSummary ?? summary).replace('{reason}', outcomeRow.failureReason)
    : summary);
  const failureTitle = [...failed, ...cancelled].map((row) => row.failureReason
    ? t.chat.delegationReceipt.failureDetail.replace('{status}', row.displayName ?? row.name).replace('{reason}', row.failureReason)
    : row.displayName ?? row.name).join('\n') || undefined;
  const mergeLabel = mergeState === 'merged'
    ? text.mergeState.chipMerged
    : mergeState === 'reported'
      ? text.mergeState.chipReported
      : mergeState === 'conflict'
        ? interpolatePlural(text.mergeState.chipConflict, conflicts.length)
        : mergeState === 'waiting'
          ? text.mergeState.chipWaiting
          : null;

  const chipButton = (
    <button /* ds-allow:button: 折叠 chip 是整行摘要入口（头像叠+两行信息），Button primitive 无此形态 */
      type="button"
      data-testid="session-member-bar-collapsed"
      onClick={openSessionAgentsPanel}
      title={failureTitle ?? visibleSummary}
      className={`${allCancelled ? 'flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-xs leading-5 text-zinc-500 opacity-75 transition-opacity hover:opacity-100 hover:text-zinc-300' : 'mb-1.5 flex w-full items-center gap-1.5 px-2 text-left text-[11px] text-zinc-500 hover:text-zinc-300'}`}
    >
      <span className="flex -space-x-1.5">
        {rows.slice(0, 4).map((row) => <ChipAvatar key={row.key} row={row} name={team?.progress.displayNames.get(row.key)} />)}
      </span>
      <span className={mixed || outcome === 'delete-incomplete' ? undefined : 'truncate'}>{visibleSummary}</span>
      {teamChip ? (
        <span data-testid="member-bar-team-action" className="ml-auto shrink-0 whitespace-nowrap pl-2 text-zinc-400">
          {teamChip.actionLabel}
        </span>
      ) : !team && mergeLabel && (
        <span data-testid="member-bar-merge-state" className="ml-auto shrink-0 pl-2 text-zinc-400">
          {mergeLabel}
        </span>
      )}
      <span aria-hidden>›</span>
    </button>
  );

  if (!allCancelled) return chipButton;

  return (
    <div className="mb-1.5 flex w-full items-center gap-1">
      {chipButton}
      <button /* ds-allow:button: 取消态折叠条右侧的紧凑关闭图标按钮，Button primitive 无此尺寸 */
        type="button"
        data-testid="session-member-bar-dismiss"
        aria-label={text.panel.closeAria}
        onClick={() => setDismissedSignature(cancelledSignature)}
        className="shrink-0 rounded p-0.5 text-zinc-600 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
      >
        <X className="h-3 w-3" aria-hidden />
      </button>
    </div>
  );
};
