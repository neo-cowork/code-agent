// ============================================================================
// RemindersUpdate (P0-6.3 Batch 5 — connectors: native ToolModule rewrite)
// ============================================================================

import { stripReminderRowIds } from '../../../../shared/utils/connectorReceiptText';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { getConnectorRegistry } from '../../../connectors';
import { stoppableWhileWaiting } from '../../../connectors/native/waitStop';
import { formatConnectorUnavailableMessage } from './connectorStatusText';
import { createFailedReceiptArtifact, createVirtualArtifact } from '../../artifacts/artifactMeta';
import {
  appleScriptFailureForDisplay,
  appleScriptWriteFailureCode,
  connectorNotFoundCode,
  describeAppleScriptWriteFailure,
} from './appleScriptWriteFailure';
import { remindersUpdateSchema as schema } from './remindersUpdate.schema';
import { remindersUpdateNoChangeError } from './remindersApprovalDetails';
import { normalizeReminderCreateTime } from '../../reminderCreateTime';
import { captureReminderBefore } from './undoMetadata';

async function executeRemindersUpdate(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  if (typeof args.list !== 'string' || args.list.length === 0) {
    return { ok: false, error: 'list must be a non-empty string', code: 'INVALID_ARGS' };
  }
  if (typeof args.reminder_id !== 'string' || args.reminder_id.length === 0) {
    return { ok: false, error: 'reminder_id must be a non-empty string', code: 'INVALID_ARGS' };
  }
  // 空更新（没带任何有效变更字段）在审批前拒绝：覆盖审批被预授/跳过的轮次，别等连接器兜底。
  const noChangeError = remindersUpdateNoChangeError(args);
  if (noChangeError) {
    return { ok: false, error: noChangeError, code: 'INVALID_ARGS' };
  }
  const reminderTime = normalizeReminderCreateTime(schema.name, args);
  if (!reminderTime.ok) return reminderTime;

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const connector = getConnectorRegistry().get('reminders');
  if (!connector) {
    return { ok: false, error: formatConnectorUnavailableMessage('reminders', 'change'), code: 'NOT_INITIALIZED' };
  }

  const locale = getHostUiLocale();
  const { separator, reminders: copy, appleScriptFailure } = getHostConnectorCopy(locale);
  try {
    const undoMetadata = await captureReminderBefore(connector, args);
    const result = await stoppableWhileWaiting(ctx.abortSignal, () => connector.execute('update_reminder', args));
    const reminder = result.data as {
      id: string;
      list: string;
      title: string;
      completed: boolean;
    };
    ctx.logger.debug('reminders_update', { id: reminder.id, list: reminder.list });
    const output = `${copy.updated}${separator.trimEnd()}\n- #${reminder.id} [${reminder.list}] ${reminder.title}${reminder.completed ? ' (completed)' : ''}`;

    return {
      ok: true,
      output,
      meta: {
        action: 'update_reminder',
        connector: 'reminders',
        id: reminder.id,
        list: reminder.list,
        title: reminder.title,
        completed: reminder.completed,
        ...undoMetadata,
        artifact: createVirtualArtifact({
          sourceTool: schema.name,
          kind: 'text',
          role: 'receipt',
          sessionId: ctx.sessionId,
          name: `${copy.updated}${separator}${reminder.title}`,
          mimeType: 'text/markdown',
          contentLength: output.length,
          preview: stripReminderRowIds(output).slice(0, 500),
          metadata: {
            connector: 'reminders',
            action: 'update_reminder',
            id: reminder.id,
            completed: reminder.completed,
            ...undoMetadata,
          },
        }),
      },
    };
  } catch (error) {
    const failure = describeAppleScriptWriteFailure(
      'Reminders',
      'Reminders update failed',
      error,
      ctx.logger,
      schema.name,
    );
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const failureName = title ? `${copy.updateFailed}${separator}${title}` : copy.updateFailed;
    const failureCode = appleScriptWriteFailureCode(error).code ?? connectorNotFoundCode(error);
    const userMessage = locale === 'en' ? appleScriptFailureForDisplay(error, 'Reminders', appleScriptFailure, failureCode) : undefined;
    return {
      ok: false,
      error: failure,
      ...(userMessage ? { userMessage } : {}),
      ...(failureCode ? { code: failureCode } : {}),
      meta: {
        action: 'update_reminder',
        connector: 'reminders',
        list: args.list,
        id: args.reminder_id,
        title: args.title,
        failureReason: failure,
        artifact: createFailedReceiptArtifact({
          sourceTool: schema.name,
          sessionId: ctx.sessionId,
          action: 'update_reminder',
          name: failureName,
          ...(userMessage ? { preview: `${failureName}${separator}${userMessage}` } : {}),
          error: failure,
          metadata: { connector: 'reminders', id: args.reminder_id, title: args.title },
        }),
      },
    };
  }
}

class RemindersUpdateHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeRemindersUpdate(args, ctx, canUseTool, onProgress);
  }
}

export const remindersUpdateModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new RemindersUpdateHandler();
  },
};
