// ============================================================================
// Reminders (P0-6.3 Batch 5 — connectors: native ToolModule rewrite)
// ============================================================================

import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { stripReminderRowIds } from '../../../../shared/utils/connectorReceiptText';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { getConnectorRegistry } from '../../../connectors';
import type { Connector, ConnectorStatus } from '../../../connectors/base';
import { isRemindersDataAccessDenied } from '../../../connectors/native/appleScriptFailure';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  isAppleScriptFailure,
} from '../../../connectors/native/osascript';
import { connectorNotFoundCode } from './appleScriptWriteFailure';
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { describeStatusDetail, formatConnectorStatus, formatConnectorUnavailableMessage } from './connectorStatusText';
import { formatConnectorNow, formatConnectorTime } from './connectorTime';
import { remindersSchema as schema } from './reminders.schema';

type RemindersAction = 'get_status' | 'list_lists' | 'list_reminders';
const pendingAccessProbes = new WeakMap<Connector, Promise<unknown>>();

interface ReminderItem {
  id: string | number;
  list: string;
  title: string;
  completed: boolean;
  remindAtMs?: number | null;
}

function formatReminder(
  reminder: ReminderItem,
  now: number,
  { separator, reminders: copy }: ReturnType<typeof getHostConnectorCopy>,
): string {
  const hasTime = typeof reminder.remindAtMs === 'number' && Number.isFinite(reminder.remindAtMs);
  const remindAt = hasTime
    ? `${copy.time}${separator}${formatConnectorTime(reminder.remindAtMs as number)}`
    : copy.noTime;
  // 到点状态由宿主按时刻比较给出，模型只转述，不自行推断。
  const dueState = hasTime && !reminder.completed
    ? ((reminder.remindAtMs as number) > now ? copy.dueLater : copy.overdue)
    : '';
  return `- #${reminder.id} [${reminder.list}] ${reminder.title}${reminder.completed ? ' (completed)' : ''} | ${remindAt}${dueState}`;
}

function buildRemindersMeta(
  ctx: ToolContext,
  action: string,
  output: string,
  metadata: Record<string, unknown>,
  name: string,
  modelGuidance?: string,
): Record<string, unknown> {
  return {
    action,
    connector: 'reminders',
    ...metadata,
    ...(modelGuidance ? { modelGuidance } : {}),
    artifact: createVirtualArtifact({
      sourceTool: schema.name,
      kind: 'text',
      sessionId: ctx.sessionId,
      name,
      mimeType: 'text/markdown',
      contentLength: output.length,
      preview: stripReminderRowIds(output).slice(0, 500),
      metadata: {
        connector: 'reminders',
        action,
        ...metadata,
      },
    }),
  };
}

async function executeReminders(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const action = args.action;
  if (typeof action !== 'string') {
    return { ok: false, error: 'action must be a string', code: 'INVALID_ARGS' };
  }
  const allowed: RemindersAction[] = ['get_status', 'list_lists', 'list_reminders'];
  if (!allowed.includes(action as RemindersAction)) {
    return { ok: false, error: `Unsupported reminders action: ${action}`, code: 'INVALID_ARGS' };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const locale = getHostUiLocale();
  const catalog = getHostConnectorCopy(locale);
  const { separator, reminders: copy } = catalog;
  const connector = getConnectorRegistry().get('reminders');
  if (!connector) {
    if (action === 'get_status') {
      const status = {
        connected: false,
        detail: 'Reminders connector is not configured in this runtime.',
        capabilities: [] as string[],
        unavailable: true,
      };
      const { output, guidance } = formatConnectorStatus('reminders', status);
      return {
        ok: true,
        output,
        meta: buildRemindersMeta(ctx, action, output, { status }, copy.read.status, guidance),
      };
    }
    return { ok: false, error: formatConnectorUnavailableMessage('reminders', 'read'), code: 'NOT_INITIALIZED' };
  }

  const startedAt = Date.now();
  let probingAccess = false;
  let probeMs = 0;
  let actionMs = 0;
  const readinessBefore = connector.getCachedStatus?.().readiness;
  try {
    if (readinessBefore === 'unchecked') {
      probingAccess = true;
      const probeStartedAt = Date.now();
      try {
        let probe = pendingAccessProbes.get(connector);
        if (!probe) {
          ctx.logger.debug('reminders', { action: 'probe_access', requestedAction: action });
          probe = connector.execute('probe_access', {}).finally(() => {
            pendingAccessProbes.delete(connector);
          });
          pendingAccessProbes.set(connector, probe);
        }
        await probe;
      } finally {
        probeMs = Date.now() - probeStartedAt;
      }
      probingAccess = false;
      if (ctx.abortSignal.aborted) {
        return { ok: false, error: 'aborted', code: 'ABORTED' };
      }
    }

    const actionStartedAt = Date.now();
    const result = await connector.execute(action, args).finally(() => {
      actionMs = Date.now() - actionStartedAt;
    });
    ctx.logger.debug('reminders', { action });

    const finish = (output: string, meta: Record<string, unknown>, formatStartedAt: number): ToolResult<string> => {
      const formatMs = Date.now() - formatStartedAt;
      const after = connector.getCachedStatus?.();
      ctx.logger.info('reminders completed', {
        action,
        readinessBefore,
        probeMs,
        actionMs,
        formatMs,
        totalMs: Date.now() - startedAt,
        readinessAfter: after?.readiness,
        detailCodeAfter: after?.detailCode,
      });
      return { ok: true, output, meta };
    };

    if (action === 'get_status') {
      const status = result.data as ConnectorStatus;
      if (status.errorCode === 'not_authorized') {
        return {
          ok: false,
          code: status.errorCode,
          error: describeStatusDetail(status) || 'Reminders access denied',
          meta: { accessProbeDenied: true },
        };
      }
      const formatStartedAt = Date.now();
      const { output, guidance } = formatConnectorStatus('reminders', status);
      return finish(
        output,
        buildRemindersMeta(ctx, action, output, { status }, copy.read.status, guidance),
        formatStartedAt,
      );
    }

    if (action === 'list_lists') {
      const lists = result.data as string[];
      const formatStartedAt = Date.now();
      const output = lists.length > 0
        ? `${copy.read.collections} (${lists.length})${separator.trimEnd()}\n- ${lists.join('\n- ')}`
        : copy.read.emptyCollections;
      return finish(
        output,
        buildRemindersMeta(ctx, action, output, { count: lists.length, lists }, copy.read.collections),
        formatStartedAt,
      );
    }

    // list_reminders
    const reminders = result.data as ReminderItem[];
    const now = Date.now();
    const formatStartedAt = Date.now();
    const output = reminders.length > 0
      ? `${formatConnectorNow(now, undefined, locale)}\n${copy.read.items} (${reminders.length})${separator.trimEnd()}\n${reminders.map((r) => formatReminder(r, now, catalog)).join('\n')}`
      : copy.read.emptyItems;
    return finish(
      output,
      buildRemindersMeta(ctx, action, output, { count: reminders.length, reminders }, copy.read.items),
      formatStartedAt,
    );
  } catch (error) {
    const isScriptFailure = isAppleScriptFailure(error);
    const failure = describeAppleScriptFailure(
      'Reminders', error,
      probingAccess
        ? { timeoutContext: 'access_probe' }
        : action === 'list_reminders'
          ? { timeoutContext: 'list_reminders' }
          : undefined,
    );
    const after = connector.getCachedStatus?.();
    ctx.logger.warn('reminders connector failed', {
      connector: 'reminders',
      code: isScriptFailure ? failure.code : 'connector_error',
      detail: appleScriptFailureLogDetail(error),
      action,
      probingAccess,
      probeMs,
      actionMs,
      readinessBefore,
      readinessAfter: after?.readiness,
      detailCodeAfter: after?.detailCode,
    });
    const displayMessage = failure.code === 'timeout' ? failure.message : catalog.appleScriptFailure[failure.code];
    const result: ToolResult<string> = {
      ok: false,
      error: isScriptFailure
        ? failure.message
        : `Reminders connector failed: ${error instanceof Error ? error.message : String(error)}`,
      code: isScriptFailure ? failure.code : (connectorNotFoundCode(error) ?? 'CONNECTOR_FAILED'),
      ...(locale === 'en' && failure.code !== 'not_authorized' ? { userMessage: displayMessage } : {}),
    };
    if (result.code === 'not_authorized') {
      if (isRemindersDataAccessDenied(error)) result.code = 'reminders_data_refused';
      else result.meta = { accessProbeDenied: true };
    }
    return result;
  }
}

class RemindersHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeReminders(args, ctx, canUseTool, onProgress);
  }
}

export const remindersModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new RemindersHandler();
  },
};
