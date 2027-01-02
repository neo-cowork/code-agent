import React, { useEffect, useRef, useState } from 'react';
import { CANCELLATION_TIMEOUTS, FOREGROUND_STALL_MODEL_DETAIL } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc';
import { ipcService } from '../../../services/ipcService';
import { useI18n } from '../../../hooks/useI18n';
import { isSessionTurnActiveNow } from '../../../hooks/useSessionTurnActive';
import type { Translations } from '../../../i18n';
import { interpolate } from '../../../i18n/interpolate';
import { useAppStore } from '../../../stores/appStore';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useMessageActionStore } from '../../../stores/messageActionStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useTaskStore } from '../../../stores/taskStore';
import { isTaskTerminalStatus } from '../../../utils/agentActivity';
import { humanizeToolStep } from '../../../utils/humanizeToolStep';
import { createLogger } from '../../../utils/logger';
import { Button } from '../../primitives/Button';

const logger = createLogger('StallNoticeLine');

interface StallNotice {
  sessionId?: string;
  level?: 'hint' | 'escalated';
  phase?: 'tool' | 'model';
  detail?: string;
  clear?: boolean;
}

function stallNoticeText(notice: StallNotice, t: Translations): string {
  const copy = t.stallNotice;
  const escalated = notice.level === 'escalated';
  if (notice.phase === 'tool') {
    const step = humanizeToolStep(notice.detail ?? '', undefined, t, undefined, 'running');
    return interpolate(escalated ? copy.toolEscalated : copy.toolHint, { step });
  }
  if (notice.detail === FOREGROUND_STALL_MODEL_DETAIL.THINKING) {
    return escalated ? copy.modelThinkingEscalated : copy.modelThinkingHint;
  }
  return escalated ? copy.modelWaitingEscalated : copy.modelWaitingHint;
}

// 停下后等这一轮真正收线（运行中 / 处理中 / 取消中都还不算），才能重发；超过取消的收线预算就放弃，
// 免得这一轮很久以后才停时冷不丁重发一遍。
function whenTurnSettles(sessionId: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const unsubscribes: Array<() => void> = [];
    const finish = (settled: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribes.forEach((unsubscribe) => unsubscribe());
      resolve(settled);
    };
    const check = () => {
      if (!isSessionTurnActiveNow(sessionId)) finish(true);
    };
    const timer = setTimeout(() => finish(false), CANCELLATION_TIMEOUTS.ROUTE_SETTLE_WAIT);
    unsubscribes.push(useSessionStore.subscribe(check), useAppStore.subscribe(check), useTaskStore.subscribe(check));
    check();
  });
}

// 重试 = 停下这一轮 + 把原问题重新问一遍（与错误卡「重试」同一条重发路径）。
async function stopAndAskAgain(sessionId: string): Promise<void> {
  try {
    await ipcService.invoke(IPC_CHANNELS.AGENT_CANCEL, { sessionId });
  } catch (error) {
    logger.warn('Stall retry: stop request failed, not resending', { sessionId, error: String(error) });
    return;
  }
  if (!(await whenTurnSettles(sessionId))) {
    logger.warn('Stall retry: turn did not settle after stop, not resending', { sessionId });
    return;
  }
  if (useSessionStore.getState().currentSessionId !== sessionId) {
    logger.info('Stall retry: user left the session before resend, skipped', { sessionId });
    return;
  }
  if (!useMessageActionStore.getState().regenerateLast()) {
    logger.warn('Stall retry: no question found to resend', { sessionId });
  }
}

// agentRowFlagged：右栏专家行已经在提示「暂无进展」。此时 spawn_agent 的卡住提示让位给行徽标，
// 其他工具的卡住提示照常显示；通知本身保留，行恢复后若仍卡住会重新露出，host 的 clear 照常清掉。
// 「重试」只给模型阶段：等模型没回答时重新问一遍能换来回答；工具卡住时重问只会把同一步再跑一次。
export const StallNoticeLine: React.FC<{ direction?: string; hidden?: boolean; agentRowFlagged?: boolean }> = ({
  direction,
  hidden = false,
  agentRowFlagged = false,
}) => {
  const { t } = useI18n();
  const sessionId = useSessionStore((state) => state.currentSessionId);
  // The command was stopped at its time limit. What still takes long is its helper looking around, and
  // "still running a command" next to the notice would say the opposite.
  const onlyHelperLeft = useBackgroundTaskStore((state) => state.tasks.some((task) => task.sessionId === sessionId
    && task.metadata?.commandTimedOut === true && !isTaskTerminalStatus(task.status)));
  const [notice, setNotice] = useState<StallNotice | null>(null);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden || Boolean(direction);

  useEffect(() => {
    const unsubscribe = ipcService.on(IPC_CHANNELS.STALL_NOTICE, (payload: StallNotice) => {
      if (payload.sessionId && payload.sessionId !== useSessionStore.getState().currentSessionId) return;
      if (hiddenRef.current && !payload.clear) return;
      if (payload.clear || !payload.level) {
        setNotice(null);
        return;
      }
      setNotice(payload);
    });
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    setNotice(null);
  }, [sessionId]);

  useEffect(() => {
    if (hidden || direction) setNotice(null);
  }, [hidden, direction]);

  if (hidden || (!direction && !notice?.level)) return null;
  if (!direction && agentRowFlagged && notice?.detail === 'spawn_agent') return null;
  if (!direction && onlyHelperLeft && notice?.phase === 'tool') return null;
  const target = notice?.sessionId ?? sessionId ?? undefined;
  // 与待决卡同一套聊天列外壳（chat-col-pad + max-w-3xl 居中），不再贴在主区最左边。
  return (
    <div className="w-full shrink-0 chat-col-pad">
      <div
        data-testid="stall-notice"
        className="mx-auto flex max-w-3xl items-center gap-2 px-1 py-1.5 text-[12px] text-zinc-500"
      >
        <span>{direction ?? (notice && stallNoticeText(notice, t))}</span>
        {!direction && notice?.phase === 'model' && target && (
          <Button
            size="sm"
            variant="ghost"
            data-testid="stall-notice-retry"
            onClick={() => {
              setNotice(null);
              void stopAndAskAgain(target);
            }}
          >
            {t.stallNotice.retry}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          data-testid="stall-notice-stop"
          onClick={() => {
            void ipcService.invoke(IPC_CHANNELS.AGENT_CANCEL, { sessionId: target });
            setNotice(null);
          }}
        >
          {t.stallNotice.stop}
        </Button>
      </div>
    </div>
  );
};
