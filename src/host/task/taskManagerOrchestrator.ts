// ============================================================================
// taskManagerOrchestrator - 会话/后台 AgentOrchestrator 构造（自 TaskManager.ts 拆出）
// ============================================================================

import { app, AppWindow, hasInteractiveUi } from '../platform';
import type { AgentEvent } from '../../shared/contract';
import { DAG_CHANNELS } from '../../shared/ipc/channels';
import { AgentOrchestrator } from '../agent/agentOrchestrator';
import { getPermissionModeManager } from '../permissions/modes';
import type { PlanningService } from '../planning';
import type { RunRegistry } from '../runtime/runRegistry';
import type { ConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';
import type { BackgroundDenialTimeout } from './backgroundDenialTimeout';
import type { BrowserTakeoverErrors } from './browserTakeoverErrors';

const logger = createLogger('TaskManager');

function isBackgroundApprovalDetached(sessionId: string): boolean {
  if (hasInteractiveUi()) return false;
  const modes = getPermissionModeManager();
  return !(modes.isUnattendedSession(sessionId) || modes.isLiveVoiceSession(sessionId)
    || modes.isUnattendedApprovalTerminal(sessionId) || modes.isUnattendedApprovalDegrade(sessionId));
}

export interface CreateTaskManagerOrchestratorDeps {
  configService: ConfigService | null;
  planningService: PlanningService | undefined;
  runRegistry: RunRegistry | undefined;
  trackEventHandling: (sessionId: string, handling: Promise<void>) => Promise<void>;
  handleAgentEvent: (sessionId: string, event: AgentEvent, eventKey: string) => Promise<void>;
}

export function createTaskManagerOrchestrator(
  deps: CreateTaskManagerOrchestratorDeps,
  sessionId: string,
  eventKey: string,
  title?: string,
  questionTaskName?: string,
  confirmBeforeRun = false,
  denial?: BackgroundDenialTimeout,
  takeover?: BrowserTakeoverErrors,
): AgentOrchestrator {
  const configService = deps.configService;
  if (!configService) throw new Error('TaskManager not initialized. Call initialize() first.');
  const orchestrator = new AgentOrchestrator({
    configService,
    planningService: deps.planningService,
    runRegistry: deps.runRegistry,
    hasApprovalUi: () => hasInteractiveUi(),
    // 后台 lane 没有页面时审批停车进收件箱（degrade），不再 60s 自动拒绝。
    // cron/heartbeat/channel/语音会话保持它们自己的停车模式，这里恒 false。
    ...(eventKey !== sessionId ? { isDetachedRun: () => isBackgroundApprovalDetached(sessionId) } : {}),
    backgroundTaskLane: eventKey !== sessionId,
    forcePermissionHandler: eventKey !== sessionId && confirmBeforeRun,
    backgroundTaskId: eventKey !== sessionId ? eventKey : undefined,
    backgroundTaskTitle: eventKey !== sessionId ? title : undefined,
    questionTaskName,
    onEvent: async (event: AgentEvent) => denial?.intercept(event) || takeover?.hold(event) ? undefined : deps.trackEventHandling(sessionId, deps.handleAgentEvent(sessionId, event, eventKey)),
    getHomeDir: () => app.getPath('home'),
    broadcastDAGEvent: (event) => {
      for (const win of AppWindow.getAllWindows()) {
        if (!win.isDestroyed() && win.webContents) {
          try {
            win.webContents.send(DAG_CHANNELS.EVENT, event);
          } catch (error) {
            logger.warn('广播 DAG 事件到渲染进程失败', { error: String(error) });
          }
        }
      }
    },
  });
  orchestrator.setSessionId(sessionId);
  return orchestrator;
}
