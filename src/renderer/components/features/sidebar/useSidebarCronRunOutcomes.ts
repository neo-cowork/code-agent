import { useEffect, useRef } from 'react';
import type { SessionStatus } from '@shared/contract/session';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../../../services/ipcService';
import { useCronStore } from '../../../stores/cronStore';
import type { SessionWithMeta } from '../../../stores/sessionStore';

/** 会话状态本身就决定这一行怎么显示（出错 / 未完成 / 运行中），不需要再看执行记录。 */
const STATUS_DECIDES_ROW: ReadonlySet<SessionStatus> = new Set<SessionStatus>([
  'error',
  'interrupted',
  'orphaned',
  'running',
  'queued',
  'paused',
  'cancelling',
]);

function needsOwnRunOutcome(session: SessionWithMeta): boolean {
  const automated =
    session.origin?.kind === 'cron' ||
    session.origin?.kind === 'heartbeat' ||
    session.type === 'schedule' ||
    session.type === 'heartbeat';
  return automated && !(session.status && STATUS_DECIDES_ROW.has(session.status));
}

/**
 * 侧栏加载会话列表时，把每条定时运行会话「自己那一次」的执行结果一起备齐。
 * 冷启动后 cronStore 只缓存每个任务最近一次执行，同一任务的旧运行在内存里查不到；
 * 这里按会话 id 向 host 查库补进 executionsBySessionId，侧栏行、项目抽屉、分组计数与筛选读同一份。
 * 同一会话的状态和更新时间都没变就不重复查。
 */
export function useSidebarCronRunOutcomes(
  sessions: readonly SessionWithMeta[],
  remoteSessions: readonly SessionWithMeta[],
): void {
  const loadSessionExecutions = useCronStore((state) => state.loadSessionExecutions);
  const requestedKeys = useRef(new Map<string, string>());
  useEffect(() => {
    const eligible = new Set<string>();
    const ids: string[] = [];
    const present = new Set<string>();
    for (const session of [...sessions, ...remoteSessions]) {
      present.add(session.id);
      if (!needsOwnRunOutcome(session)) continue;
      eligible.add(session.id);
      const key = `${session.status ?? ''}|${session.updatedAt}`;
      if (requestedKeys.current.get(session.id) === key) continue;
      requestedKeys.current.set(session.id, key);
      ids.push(session.id);
    }
    // 删掉 / 归档出列表的会话不再占着键；再出现时重新查一次。
    for (const id of requestedKeys.current.keys()) {
      if (!present.has(id)) requestedKeys.current.delete(id);
    }
    // Delivery can outlast the bounded rechecks without changing the session key.
    const unsubscribe = ipcService.on(IPC_CHANNELS.CRON_EXECUTION_SETTLED, ({ sessionId }) => {
      if (eligible.has(sessionId)) void loadSessionExecutions([sessionId]);
    });
    if (ids.length > 0) void loadSessionExecutions(ids);
    return unsubscribe;
  }, [loadSessionExecutions, remoteSessions, sessions]);
}
