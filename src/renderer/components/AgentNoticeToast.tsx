// ============================================================================
// AgentNoticeToast - agent:notice 事件订阅（headless，复用 BudgetAlertNotice 范式）
// ============================================================================
// host 侧发结构化 reason code + 参数（AgentNoticeEvent），这里按 i18n 模板渲染成 toast。
// 2026-08-08：接管此前挂在 AgentEvent 'notification' 分支、渲染侧零消费者的 5 处甲类通知。
import { useEffect } from 'react';
import { toast } from '../hooks/useToast';
import { ipcService } from '../services/ipcService';
import { IPC_CHANNELS } from '@shared/ipc';
import type { AgentNoticeEvent } from '@shared/ipc/handlers';
import { useI18n } from '../hooks/useI18n';
import { interpolate, interpolatePlural } from '../i18n/interpolate';
import { resolveRoleName, useRoleLabelsStore } from '../stores/roleLabelsStore';
import { languages, type Translations } from '../i18n';

const WARNING_REASON_CODES = new Set<AgentNoticeEvent['reasonCode']>([
  'heartbeat_check_failed',
  'heartbeat_status_alert',
  'historical_images_omitted',
]);

export function formatAgentNoticeToast(event: AgentNoticeEvent, t: Translations): string {
  const an = t.notices.agentNotice;
  const params = event.params ?? {};
  switch (event.reasonCode) {
    case 'heartbeat_check_failed':
      return interpolate(an.heartbeatCheckFailed, {
        name: params.name ?? '',
        error: params.error ?? '',
        count: params.consecutiveFailures ?? 0,
      });
    case 'heartbeat_status_alert':
      return interpolate(an.heartbeatStatusAlert, {
        name: params.name ?? '',
        status: params.status ?? '',
      });
    case 'auto_agent_awaiting_approval':
      return an.autoAgentAwaitingApproval;
    case 'delegate_mode_active':
      return an.delegateModeActive;
    case 'agent_routed': {
      const language = t === languages.en ? 'en' : 'zh';
      // Explicit .md routing preserves frontmatter name as both id and name
      // (parseAgentMd → getPredefinedAgent → resolveExplicitAgentRouting).
      // Unrelated auto-routing names have no role entry and stay verbatim.
      const id = params.agentName ?? '';
      const names = useRoleLabelsStore.getState().names[language];
      return interpolate(an.agentRouted, { agentName: Object.hasOwn(names, id) ? resolveRoleName(id, language) : id });
    }
    case 'historical_images_omitted':
      return interpolatePlural(an.historicalImagesOmitted, params.count ?? 0);
    case 'interaction_response_expired': {
      const kindMap: Record<NonNullable<NonNullable<AgentNoticeEvent['params']>['kind']>, string> = an.expiredDecisionKinds;
      const kind = params.kind && Object.hasOwn(kindMap, params.kind)
        ? kindMap[params.kind]
        : t.chatIo.request;
      return interpolate(an.interactionResponseExpired, { kind });
    }
    default: {
      // 穷举检查：新增 reasonCode 忘记在这里加分支会在此处报编译错误
      const exhaustive: never = event.reasonCode;
      return exhaustive;
    }
  }
}

/**
 * 订阅 agent:notice 事件并弹 toast。heartbeat 系告警走 warning，其余为 info。
 */
export function AgentNoticeToast(): null {
  const { t } = useI18n();
  useEffect(() => {
    const unsubscribe = ipcService.on(IPC_CHANNELS.AGENT_NOTICE, (event: AgentNoticeEvent) => {
      const message = formatAgentNoticeToast(event, t);
      if (WARNING_REASON_CODES.has(event.reasonCode)) {
        toast.warning(message);
      } else {
        toast.info(message);
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [t]);

  return null;
}
