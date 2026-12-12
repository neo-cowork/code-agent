// ============================================================================
// cronConnectorLost —— 无人值守运行发现连接器登录丢失 → 待过目收件箱记一条（同连接器同日至多一条）
// ============================================================================
// 两个来源（都只认 CONFIRMED 信号，见 docs/architecture/connector-lost-login-signals.md）：
//   ① 运行前预检：角色声明的核心 CLI 连接器先等一次新探测，落定后缓存带 lostReason 才算；
//   ② 运行后扫描：工具结果带 MCP 401 标记（mcpAuthorizationRequired）。
// 去重键 = 连接器 + 本地日历日（eventId `connector_lost:<连接器>:<YYYY-MM-DD>`）：进程内集合 +
// 记录上 pendingReview.connectorLost.days 双保险。时钟由调用方注入，这里不读系统时间。
// 文案面向用户：只写连接器显示名，不写 id / 错误码。
// ============================================================================

import type { CronJobDefinition } from '../../shared/contract/cron';
import type { Message } from '../../shared/contract/message';
import { CLI_CONNECTOR_DESCRIPTORS } from '../../shared/constants/cliConnectorDescriptors';
import { CONNECTOR_CARD_TIMEOUTS } from '../../shared/constants/timeouts';
import { resolveSessionConnectorIds } from '../../shared/contract/expertConnectors';
import { resolveAgent } from '../agent/agentRegistry';
import { MCP_AUTHORIZATION_REQUIRED_METADATA_KEY } from '../mcp/mcpErrors';
import {
  awaitCliConnectorStatusProbe,
  getCachedCliConnectorConnectionStatus,
  isCliConnectorId,
} from '../connectors/cli/cliConnectorStatusCache';
import { getSessionAutomationService } from '../services/sessionAutomation';
import { getHostUiLocale, type HostUiLocale } from '../config/hostUiLocale';
import { sessionAutomationNoticeCopy } from '../../shared/i18n/sessionAutomationNotice';
import { notificationService } from '../services/infra/notificationService';
import { getCronAutomationType, localDayKey } from './cronAutomationBridge';
import { isReadOnlySourceChatCronRoutine } from './cronSourceChatContext';

const recordedKeys = new Set<string>();
const recordingKeys = new Map<string, Promise<void>>();

function displayName(connectorId: string, locale: HostUiLocale): string {
  const descriptor = CLI_CONNECTOR_DESCRIPTORS.find((item) => item.id === connectorId);
  return (locale === 'en' ? descriptor?.displayNameEn : undefined) ?? descriptor?.displayName ?? connectorId;
}

function coreCliConnectorIds(roleId: string | undefined): string[] {
  if (!roleId) return [];
  const ids = resolveSessionConnectorIds({ expertConnectors: resolveAgent(roleId)?.connectors });
  return ids.filter((id) => isCliConnectorId(id));
}

/** 运行前预检：任务角色声明的 CLI 连接器里，探测确认登录丢失的 id。 */
function precheckLostCliConnectors(roleId: string | undefined): string[] {
  return coreCliConnectorIds(roleId).filter((id) => getCachedCliConnectorConnectionStatus(id)?.lostReason);
}

/**
 * 角色声明了核心 CLI 连接器时，先等一次新探测再读缓存。
 * 没有核心 CLI 连接器 → none（不探测）。
 * 探测超时 / 失败 / 没人注册入口 → fail-open（忽略可能过期的缓存，照常跑）。
 * 探测落定后缓存仍带 lostReason → lost。
 */
export async function refreshLostCoreCliConnectors(roleId: string | undefined): Promise<
  | { kind: 'none' }
  | { kind: 'clear' }
  | { kind: 'lost'; ids: string[] }
  | { kind: 'fail-open'; probe: 'timeout' | 'error' | 'not-registered'; message?: string; waitMs: number }
> {
  if (coreCliConnectorIds(roleId).length === 0) return { kind: 'none' };
  const waitMs = CONNECTOR_CARD_TIMEOUTS.CLI_STATUS_PROBE_WAIT_MS;
  const probe = await awaitCliConnectorStatusProbe(waitMs);
  if (probe.kind !== 'filled') {
    return {
      kind: 'fail-open',
      probe: probe.kind,
      ...(probe.kind === 'error' ? { message: probe.message } : {}),
      waitMs,
    };
  }
  const lostIds = precheckLostCliConnectors(roleId);
  return lostIds.length > 0 ? { kind: 'lost', ids: lostIds } : { kind: 'clear' };
}

/** 运行后扫描：工具结果里带 MCP 401 标记的服务器名。 */
export function scanLostMcpConnectors(messages: readonly Pick<Message, 'toolResults'>[]): string[] {
  const found = new Set<string>();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      const metadata = result.metadata as Record<string, unknown> | undefined;
      if (result.success || !metadata?.[MCP_AUTHORIZATION_REQUIRED_METADATA_KEY]) continue;
      const server = metadata.serverName ?? metadata.server;
      if (typeof server === 'string' && server) found.add(server);
    }
  }
  return [...found];
}

/** 每个（连接器, 本地日）至多一条收件箱记录；失败只记日志，不影响运行结果。 */
export async function recordCronConnectorLost(
  definition: CronJobDefinition,
  connectorIds: readonly string[],
  now: () => number,
  { notify = false }: { notify?: boolean } = {},
): Promise<void> {
  const nowMs = now();
  const day = localDayKey(nowMs);
  for (const connectorId of new Set(connectorIds)) {
    const eventId = `connector_lost:${connectorId}:${day}`;
    while (recordingKeys.has(eventId)) {
      await recordingKeys.get(eventId);
    }
    if (recordedKeys.has(eventId)) continue;
    let resolveWrite!: () => void;
    const writeFinished = new Promise<void>((resolve) => {
      resolveWrite = resolve;
    });
    recordingKeys.set(eventId, writeFinished);
    try {
      const service = getSessionAutomationService();
      const type = getCronAutomationType(definition);
      const existing = service.getBySourceRef(type, definition.id);
      const previous = existing?.config?.pendingReview?.connectorLost;
      if (previous?.days[connectorId] === day) {
        recordedKeys.add(eventId);
        continue;
      }
      const locale = getHostUiLocale();
      const line = sessionAutomationNoticeCopy[locale].cronConnectorLost(displayName(connectorId, locale));
      // 同一天丢了多个连接器：追加而不是覆盖；换了一天则从新一天重新记
      const summary = previous?.summary && previous.summaryDay === day ? `${previous.summary}\n${line}` : line;
      const recorded = await service.recordEvent({
        type,
        sourceRefId: definition.id,
        event: 'completed',
        status: 'pending_review', // 回流消息标题显示「待过目」；记录自身状态由 recordStatus 钉住不变
        recordStatus: existing?.status,
        ...(isReadOnlySourceChatCronRoutine(definition) ? { skipSourceSessionMessage: true } : {}),
        summary: line,
        configPatch: {
          pendingReview: {
            ...(existing?.config?.pendingReview ?? {}),
            at: nowMs,
            connectorLost: { days: { ...(previous?.days ?? {}), [connectorId]: day }, summary, summaryDay: day },
          },
        },
        eventId,
      });
      if (!recorded) continue;
      recordedKeys.add(eventId);
    } catch (error) {
      console.error('[CronService] Failed to record connector-lost automation event:', error);
      continue;
    } finally {
      recordingKeys.delete(eventId);
      resolveWrite();
    }
    if (notify) {
      try {
        notificationService.notifyCronConnectorLost({ connectorId });
      } catch (error) {
        console.error('[CronService] Failed to notify about a signed-out connector:', error);
      }
    }
  }
}
