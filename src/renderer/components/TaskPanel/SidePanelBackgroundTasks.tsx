// ============================================================================
// SidePanelBackgroundTasks - 侧栏「后台任务」区里，Neo 在本会话派到后台的活
// ----------------------------------------------------------------------------
// 用户说「后台把…」时走 delegate_task：任务记在后台账本里，会话本身并没有被移到后台，
// 所以只读 backgroundSessions 的面板看不到它。这里复用 useSessionAgentRows 这一份行数据，
// 停止也走行级停的共用通道，不另起状态、不另开轮询。
// ============================================================================

import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleStop, Clock3, Loader2, Square, XCircle } from 'lucide-react';
import { isTerminalTaskStatus } from '@shared/contract/backgroundTask';
import { useI18n } from '../../hooks/useI18n';
import { useSessionAgentRows } from '../../hooks/useSessionAgentRows';
import { useBackgroundTaskStore } from '../../stores/backgroundTaskStore';
import { useMemberViewStore } from '../../stores/memberViewStore';
import { useSwarmStore } from '../../stores/swarmStore';
import { describeLastToolStep, resolveAgentActivityStepStatus } from '../../utils/agentActivity';
import {
  agentRowStatusLabel,
  agentRowStopRunId,
  agentRowStopTarget,
  isIncompleteCronRow,
} from '../../utils/agentRowPresentation';
import type { AgentRow } from '../../utils/agentRows';
import { stopSessionAgent } from '../../utils/stopSessionAgent';
import { Button } from '../primitives';

/**
 * 行内可点的标题区。Button 把内容包在一层 span 里，这层不收窄的话长文字会压到右侧「停止」下面；
 * 悬停也不铺底色，行本身已经有卡片底。
 */
export const SIDE_PANEL_ROW_OPEN_CLASS = 'min-w-0 flex-1 !justify-start !px-0 !py-0 text-left hover:!bg-transparent [&>span]:min-w-0 [&>span]:flex-1';

type RowState = 'running' | 'queued' | 'waiting' | 'incomplete' | 'completed' | 'stopped' | 'failed';

const ROW_STATE: Record<AgentRow['status'], RowState> = {
  working: 'running',
  standby: 'queued',
  waiting: 'waiting',
  done: 'completed',
  cancelled: 'stopped',
  failed: 'failed',
};

const STATE_ICON: Record<RowState, React.ReactNode> = {
  running: <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-badge-info" aria-hidden="true" />,
  queued: <Clock3 className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />,
  waiting: <Clock3 className="h-3.5 w-3.5 shrink-0 text-badge-warning" aria-hidden="true" />,
  incomplete: <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-badge-warning" aria-hidden="true" />,
  completed: <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-badge-success" aria-hidden="true" />,
  stopped: <CircleStop className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />,
  failed: <XCircle className="h-3.5 w-3.5 shrink-0 text-badge-danger" aria-hidden="true" />,
};

function rowState(row: AgentRow): RowState {
  if (row.hold === 'approval') return 'waiting';
  if (isIncompleteCronRow(row)) return 'incomplete';
  return ROW_STATE[row.status];
}

export function isBackgroundTaskRowRunning(row: AgentRow): boolean {
  return rowState(row) === 'running';
}

/** 本会话派到后台的任务。团队成员有自己的面板，这里不列；预选待命的成员也不是后台任务。 */
export function useSidePanelBackgroundTaskRows(sessionId: string | null): AgentRow[] {
  const { rows } = useSessionAgentRows(sessionId);
  return useMemo(
    () => rows.filter((row) => row.task !== undefined || row.node?.background === true),
    [rows],
  );
}

export const SidePanelBackgroundTasks: React.FC<{
  rows: AgentRow[];
  sessionId: string | null;
  formatElapsed: (startedAt: number) => string;
}> = ({ rows, sessionId, formatElapsed }) => {
  const { t } = useI18n();
  const sp = t.workbenchTabs.sidePanelFourQuestions;
  const bar = t.expert.memberBar;
  const setViewingMemberId = useMemberViewStore((state) => state.setViewingMemberId);
  const activeRunId = useSwarmStore((state) => (
    state.activeSessionId === sessionId ? state.activeRunId : undefined
  ));
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const [stopHintKey, setStopHintKey] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  const stop = async (row: AgentRow) => {
    if (stoppingKey) return;
    setStoppingKey(row.key);
    setStopHintKey(null);
    try {
      const result = await stopSessionAgent(
        agentRowStopTarget(row),
        sessionId,
        agentRowStopRunId(row, sessionId, activeRunId),
      );
      if (result !== 'stopped') setStopHintKey(row.key);
      if (row.task) await useBackgroundTaskStore.getState().refreshTasks().catch(() => undefined);
    } finally {
      setStoppingKey(null);
    }
  };

  const clearFinished = async () => {
    if (!sessionId || clearing) return;
    setClearing(true);
    try {
      await useBackgroundTaskStore.getState().dismissEndedTasks(sessionId);
    } catch {
      // 没清掉时行原样留着，用户可以再点
    } finally {
      setClearing(false);
    }
  };

  const statusLine = (row: AgentRow, state: RowState): string => {
    if (state === 'queued') return t.sessionReplay.dialog.taskQueued;
    // 停止、完成两态与同区的后台会话行用同一个词；未完成定时任务与其余结局走「专家」面板的共用说法
    if (state === 'stopped') return t.backgroundPanel.stoppedLine;
    if (state === 'completed') return t.outcomeWords.completed.timeline.label;
    if (state !== 'running') return agentRowStatusLabel(row, t);
    const step = row.task?.progress?.lastToolStep ?? row.node?.lastToolStep;
    // 账本里委派任务的 startedAt 会随每一步往后挪，拿它计时会跳回 0 秒；从交办时刻算起才稳定
    const startedAt = row.task?.createdAt ?? row.node?.createdAt;
    return [
      startedAt === undefined ? agentRowStatusLabel(row, t) : formatElapsed(startedAt),
      describeLastToolStep(step, t, resolveAgentActivityStepStatus({ step, working: true, activityIds: [] })),
    ].filter(Boolean).join(' · ');
  };

  const hasFinished = rows.some((row) => row.task && isTerminalTaskStatus(row.task.status));

  return (
    <>
      {rows.map((row) => {
        const state = rowState(row);
        const title = row.displayName ?? row.name;
        const line = statusLine(row, state);
        const stopping = stoppingKey === row.key;
        return (
          <div
            key={row.key}
            data-testid="sidepanel-bg-task-item"
            data-status={state}
            className="flex min-w-0 items-center gap-2 rounded-lg bg-zinc-900/90 px-2.5 py-2"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={SIDE_PANEL_ROW_OPEN_CLASS}
              onClick={() => setViewingMemberId(row.key)}
              data-testid="sidepanel-bg-task-open"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {STATE_ICON[state]}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-zinc-200" title={title}>{title}</div>
                  <div
                    className="truncate text-[11px] text-zinc-400"
                    title={line}
                    data-testid="sidepanel-bg-task-status"
                  >
                    {line}
                  </div>
                  {stopHintKey === row.key ? (
                    <div className="truncate text-[11px] text-badge-warning" role="alert" data-testid="sidepanel-bg-task-stop-hint">
                      {bar.panel.stopFailedHint}
                    </div>
                  ) : null}
                </div>
              </div>
            </Button>
            {row.stoppable ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                className="shrink-0 !px-2 !py-1 text-[11px]"
                leftIcon={<Square className="h-3 w-3 fill-current" />}
                aria-label={t.backgroundPanel.stopAria.replace('{title}', () => title)}
                disabled={stopping}
                onClick={() => { void stop(row); }}
                data-testid="sidepanel-bg-task-stop"
              >
                {stopping ? bar.stopAllStopping : sp.stopButton}
              </Button>
            ) : null}
          </div>
        );
      })}
      {hasFinished ? (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="!px-2 !py-0.5 text-[11px]"
            disabled={clearing}
            onClick={() => { void clearFinished(); }}
            data-testid="sidepanel-bg-task-clear-finished"
          >
            {bar.clearFinished}
          </Button>
        </div>
      ) : null}
    </>
  );
};
