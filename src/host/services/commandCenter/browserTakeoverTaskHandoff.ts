import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../shared/constants';
import { BROWSER_TAKEOVER_TASK_COPY } from '../../../shared/i18n/browserTakeoverTask';
import type { Message } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { isDeliverableArtifact } from '../../../shared/contract/artifactRoleRegistry';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import type { BackgroundTaskStore } from '../../task/backgroundTaskStore';
import { getTaskDeliveryFailure } from '../../task/taskDeliveryVerdict';
import { createLogger } from '../infra/logger';
import { notificationService } from '..';
import { getConfiguredKeptBrowserRegistry } from '../surfaceExecution/keptBrowserRegistryBinding';
import type { SessionCommandTask } from './sessionCommandCenter';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';

const logger = createLogger('BrowserTakeoverTaskHandoff');

function withOrderedToolResults(messages: readonly Message[]): Message[] {
  const standaloneIds = new Set(messages.flatMap((message) => (message.toolResults ?? []).map((result) => result.toolCallId)));
  return messages.map((message) => ({
    ...message,
    toolResults: [
      ...(message.toolResults ?? []),
      ...(message.toolCalls ?? []).flatMap((call) => call.result && !standaloneIds.has(call.id) ? [call.result] : []),
    ],
  }));
}

export function hasBrowserTakeoverRefusal(messages: readonly Message[]): boolean {
  const results = withOrderedToolResults(messages).flatMap((message) => message.toolResults ?? []);
  const lastError = results.findLast((result) => {
    const metadata = result.metadata;
    const surfaceError = metadata?.surfaceExecutionErrorV1 as { code?: unknown } | undefined;
    return !result.success && (metadata?.code ?? surfaceError?.code) !== 'SURFACE_SESSION_BUSY';
  });
  return lastError?.metadata?.code === 'SECRET_REF_ORIGIN_MISMATCH'
    && lastError.metadata.surfaceSessionState === 'waiting_human';
}

export function resolveBrowserTakeoverTaskHandoff(
  sessionId: string | undefined,
  messages: readonly Message[],
  deliveryFailure: ReturnType<typeof getTaskDeliveryFailure>,
): string | undefined {
  if (!sessionId || deliveryFailure !== undefined) return undefined;
  if (!hasBrowserTakeoverRefusal(messages)) return undefined;
  return getConfiguredKeptBrowserRegistry()?.getTakeoverParkAlive(sessionId)?.serviceKey;
}

export async function readStoredBrowserTakeoverTaskHandoff(sessionId: string): Promise<string | undefined> {
  if (!getConfiguredKeptBrowserRegistry()?.getTakeoverParkAlive(sessionId)) return undefined;
  try {
    const { getSessionManager } = await import('../infra/sessionManager');
    const messages = await getSessionManager().getMessages(sessionId);
    const lastUser = messages.findLastIndex((message) => message.role === 'user');
    const turn = withOrderedToolResults(messages.slice(Math.max(lastUser, 0)));
    const artifactCount = turn.flatMap((message) => message.toolResults ?? [])
      .flatMap((result) => collectToolArtifactsFromMetadata(result.metadata)).filter(isDeliverableArtifact).length;
    return resolveBrowserTakeoverTaskHandoff(sessionId, turn, getTaskDeliveryFailure(turn, artifactCount));
  } catch (error) {
    logger.warn('Could not verify browser takeover against stored messages', {
      sessionId,
      errorType: error instanceof Error ? error.name : typeof error,
    });
    return undefined;
  }
}

export function isBrowserTakeoverParkCurrent(sessionId: string, serviceKey: string): boolean {
  return getConfiguredKeptBrowserRegistry()?.getTakeoverParkAlive(sessionId)?.serviceKey === serviceKey;
}

export function notifyBrowserTakeoverTaskHandoff(
  sessionId: string,
  serviceKey: string,
  onResolved?: (claimed: boolean) => void,
): boolean {
  const dedupeKey = `browser-takeover:${sessionId}`;
  if (!getConfiguredKeptBrowserRegistry()?.onTakeoverParkResolved(sessionId, serviceKey, (claimed) => {
    notificationService.retractNeedsInput(dedupeKey, { reusable: true });
    onResolved?.(claimed);
  })) return false;
  const { label, reason } = BROWSER_TAKEOVER_TASK_COPY[resolveSessionTaskResultLocale()];
  notificationService.notifyNeedsInput({ sessionId, title: label, body: reason, dedupeKey, tool: 'Browser' });
  return true;
}

export function registerBrowserTakeoverHandoff(task: SessionCommandTask, serviceKey: string): 'completed' | 'failed' {
  if (notifyBrowserTakeoverTaskHandoff(task.sessionId, serviceKey, (claimed) => settleBrowserTakeoverLedgerTask(task.id, claimed))) {
    task.browserTakeoverWaiting = true;
    task.browserTakeoverServiceKey = serviceKey;
  }
  return task.browserTakeoverWaiting ? 'completed' : 'failed';
}

function settleBrowserTakeoverLedgerTask(taskId: string, claimed: boolean, settledAt = Date.now()): void {
  const ledger = getBackgroundTaskLedger();
  const task = ledger.getTask(taskId);
  if (task?.failure?.reason !== BACKGROUND_TASK_BROWSER_TAKEOVER) return;
  ledger.upsertTask({
    id: taskId,
    status: claimed ? 'completed' : 'cancelled',
    updatedAt: settledAt,
    completedAt: settledAt,
    summary: '',
    metadata: { ...task.metadata, resultMarkdown: undefined },
    // The existing upsert preserves an omitted failure. Clear its reason and message.
    failure: { message: '' },
  });
}

/** Browser parks are process-local; recovered ledger rows can outlive their windows. */
export function cancelOrphanedBrowserTakeoverTasks(
  store: BackgroundTaskStore, taskIds: readonly string[], settledAt = Date.now(),
): void {
  const registry = getConfiguredKeptBrowserRegistry();
  for (const id of taskIds) {
    const task = store.loadTerminalTask(id);
    if (task?.failure?.reason !== BACKGROUND_TASK_BROWSER_TAKEOVER) continue;
    if (task.sessionId && registry?.getTakeoverParkAlive(task.sessionId)) continue;
    store.persistTerminalTask({
      ...task,
      status: 'cancelled',
      updatedAt: settledAt,
      completedAt: settledAt,
      summary: '',
      metadata: task.metadata ? { ...task.metadata, resultMarkdown: undefined } : undefined,
      failure: undefined,
    });
  }
}
