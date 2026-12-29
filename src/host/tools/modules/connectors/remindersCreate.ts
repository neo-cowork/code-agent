// ============================================================================
// RemindersCreate (P0-6.3 Batch 5 — connectors: native ToolModule rewrite)
// ============================================================================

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
import { normalizeReminderCreateTime } from '../../reminderCreateTime';
import { getConnectorRegistry } from '../../../connectors';
import { stoppableWhileWaiting } from '../../../connectors/native/waitStop';
import { formatConnectorUnavailableMessage } from './connectorStatusText';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  isAppleScriptFailure,
} from '../../../connectors/native/osascript';
import { createFailedReceiptArtifact, createVirtualArtifact } from '../../artifacts/artifactMeta';
import { appleScriptFailureForDisplay, appleScriptWriteFailureCode, connectorNotFoundCode } from './appleScriptWriteFailure';
import type { AppleScriptFailureCode } from '../../../connectors/native/appleScriptFailure';
import { remindersCreateSchema as schema } from './remindersCreate.schema';
import { formatConnectorTime } from './connectorTime';
import { omitUnrequestedReminderNotes } from '../../reminderUnrequestedNotes';
import type { UnconfirmedWriteOutcome } from '../../../services/commandCenter/sessionTaskOutcomeFields';

const RECONCILE_LIMIT = 200;
const REMIND_AT_TOLERANCE_MS = 60_000;
const NO_BASH_RETRY_ONCE_GUIDANCE =
  'Do not work around this by running osascript or AppleScript through Bash or any script; at most retry reminders_create once or tell the user.';
const NO_BASH_NO_RETRY_GUIDANCE =
  'Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user.';

interface CreatedReminder {
  id: string;
  list: string;
  title: string;
  completed: boolean;
  notes?: string;
  remindAtMs?: number | null;
}

function relativeReminderDay(remindAtMs: number, timeZone: string, labels: readonly string[], nowMs = Date.now()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const calendarDate = (date: Date) => formatter.formatToParts(date)
    .filter((part) => part.type === 'year' || part.type === 'month' || part.type === 'day')
    .map((part) => part.value).join('-');
  const target = calendarDate(new Date(remindAtMs));
  for (const [days, label] of labels.entries()) {
    const candidate = new Date(nowMs);
    // Advance calendar days in the process time zone, including DST transitions.
    candidate.setDate(candidate.getDate() + days);
    if (calendarDate(candidate) === target) return label;
  }
  return '';
}

function buildRemindersCreateSuccessResult(
  reminder: CreatedReminder,
  args: Record<string, unknown>,
  ctx: ToolContext,
  reconciled = false,
): ToolResult<string> {
  const locale = getHostUiLocale();
  const { separator, reminders: copy } = getHostConnectorCopy(locale);
  const undoMetadata = reminder.id
    ? { undoable: true as const }
    : {
        undoable: false as const,
        undoUnavailableReason: 'Created reminder did not return a stable id.',
      };
  ctx.logger.debug('reminders_create', { list: reminder.list, title: reminder.title });
  const notes = typeof args.notes === 'string' ? args.notes : '';
  // Only the connector's read-back is authoritative, including an explicit null.
  const remindAtMs = typeof reminder.remindAtMs === 'number' && Number.isFinite(reminder.remindAtMs)
    ? reminder.remindAtMs : null;
  let remindAtText: string;
  if (remindAtMs !== null) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const relativeDay = relativeReminderDay(remindAtMs, timeZone, copy.days);
    remindAtText = copy.timeContext(formatConnectorTime(remindAtMs, timeZone, locale), relativeDay ? [relativeDay, timeZone] : [timeZone]);
  } else {
    remindAtText = reminder.remindAtMs === null ? copy.notSet : copy.unknownTime;
  }
  const receiptTitle = reconciled ? copy.alreadyExists : copy.created;
  const baseOutput = `${receiptTitle}${separator.trimEnd()}\n- [${reminder.list}] ${reminder.title}${reminder.completed ? ' (completed)' : ''}\n${copy.time}${separator}${remindAtText}`;
  const output = reconciled ? `${baseOutput}\n${copy.reconciledNote}` : baseOutput;

  return {
    ok: true,
    output,
    meta: {
      action: 'create_reminder',
      connector: 'reminders',
      id: reminder.id,
      ...undoMetadata,
      list: reminder.list,
      title: reminder.title,
      completed: reminder.completed,
      remindAtMs,
      notes,
      previewItem: {
        kind: 'reminder',
        title: reminder.title,
        subtitle: reminder.list,
        status: reminder.completed ? 'applied' : 'ready',
        content: {
          text: [
            `[${reminder.list}] ${reminder.title}`,
            remindAtText ? `${copy.time}${separator}${remindAtText}` : null,
            notes ? `${copy.notes}${separator}${notes}` : null,
            reconciled && locale === 'en' ? copy.reconciledNote : null,
          ].filter(Boolean).join('\n'),
          summary: remindAtText ? `${reminder.list} · ${remindAtText}` : reminder.list,
        },
        actions: [
          { kind: 'copy', label: 'Copy' },
          { kind: 'open', label: 'Open' },
        ],
        priority: 80,
      },
      artifact: createVirtualArtifact({
        sourceTool: schema.name,
        kind: 'text',
        role: 'receipt',
        sessionId: ctx.sessionId,
        name: `${receiptTitle}${separator}${reminder.title}`,
        mimeType: 'text/markdown',
        contentLength: output.length,
        preview: output.slice(0, 500),
        metadata: {
          connector: 'reminders',
          action: 'create_reminder',
          id: reminder.id,
          ...undoMetadata,
          list: reminder.list,
          title: reminder.title,
          completed: reminder.completed,
          remindAtMs,
        },
      }),
    },
  };
}

type CreateFailureOutcome = 'failed' | UnconfirmedWriteOutcome;

function buildRemindersCreateFailureResult(
  failure: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  code?: AppleScriptFailureCode,
  outcome: CreateFailureOutcome = 'failed',
  userMessageOverride?: string,
): ToolResult<string> {
  const locale = getHostUiLocale();
  const { separator, reminders: copy, appleScriptFailure } = getHostConnectorCopy(locale);
  const titlePrefix = outcome === 'uncertain'
    ? copy.createUncertain
    : outcome === 'partial' || outcome === 'unconfirmed'
      ? copy.createUnconfirmed
      : copy.createFailed;
  const name = `${titlePrefix}${separator}${String(args.title)}`;
  const userMessage = userMessageOverride
    ?? (outcome === 'uncertain'
      ? copy.uncertainCreated
      : outcome === 'unconfirmed'
        ? copy.unconfirmed
        : locale === 'en'
          ? appleScriptFailureForDisplay(undefined, 'Reminders', appleScriptFailure, code)
          : undefined);
  return {
    ok: false,
    error: failure,
    ...(userMessage ? { userMessage } : {}),
    // AppleScript 失败码随结果下发（与 calendar.ts 同形；classify 的 perm_automation
    // 判据读 metadata.code，缺了它 reminders_create 的授权被拒发不出环境卡片）。
    ...(code ? { code } : {}),
    meta: {
      action: 'create_reminder',
      connector: 'reminders',
      list: args.list,
      title: args.title,
      ...(outcome !== 'failed' ? { createOutcome: outcome } : {}),
      failureReason: failure,
      artifact: createFailedReceiptArtifact({
        sourceTool: schema.name,
        sessionId: ctx.sessionId,
        action: 'create_reminder',
        name,
        ...(userMessage ? { preview: `${name}${separator}${userMessage}` } : {}),
        error: failure,
        metadata: { connector: 'reminders', list: args.list, title: args.title },
      }),
    },
  };
}

function normalizeSanitizedReminderText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\r\n|[|\r\n\t]/g, ' ').trim();
}

function matchesExpectedReminder(item: CreatedReminder, args: Record<string, unknown>): boolean {
  if (item.completed) return false;
  const expectedTitle = normalizeSanitizedReminderText(args.title);
  if (normalizeSanitizedReminderText(item.title) !== expectedTitle) return false;
  const expectedNotes = normalizeSanitizedReminderText(args.notes);
  if (expectedNotes !== '') {
    if (normalizeSanitizedReminderText(item.notes) !== expectedNotes) return false;
  }
  if (typeof args.remind_at_ms === 'number' && Number.isFinite(args.remind_at_ms)) {
    if (typeof item.remindAtMs !== 'number' || !Number.isFinite(item.remindAtMs)) return false;
    if (Math.abs(item.remindAtMs - args.remind_at_ms) > REMIND_AT_TOLERANCE_MS) return false;
  }
  return true;
}

function findPartialReminder(
  items: CreatedReminder[],
  args: Record<string, unknown>,
  copy: ReturnType<typeof getHostConnectorCopy>['reminders'],
): { item: CreatedReminder; reasons: string[] } | undefined {
  const expectedTitle = normalizeSanitizedReminderText(args.title);
  if (!expectedTitle) return undefined;
  const expectedNotes = normalizeSanitizedReminderText(args.notes);
  const candidates: Array<{ item: CreatedReminder; reasons: string[]; missingField: boolean }> = [];
  for (const item of items) {
    if (item.completed) continue;
    if (normalizeSanitizedReminderText(item.title) !== expectedTitle) continue;
    const reasons: string[] = [];
    let missingField = false;
    if (expectedNotes !== '') {
      const actualNotes = normalizeSanitizedReminderText(item.notes);
      if (actualNotes === '') {
        reasons.push(copy.partialMissingNotes);
        missingField = true;
      } else if (actualNotes !== expectedNotes) {
        reasons.push(copy.partialNotesMismatch);
      }
    }
    if (typeof args.remind_at_ms === 'number' && Number.isFinite(args.remind_at_ms)) {
      if (typeof item.remindAtMs !== 'number' || !Number.isFinite(item.remindAtMs)) {
        reasons.push(copy.partialMissingTime);
        missingField = true;
      } else if (Math.abs(item.remindAtMs - args.remind_at_ms) > REMIND_AT_TOLERANCE_MS) {
        reasons.push(copy.partialTimeMismatch);
      }
    }
    if (reasons.length > 0) {
      candidates.push({ item, reasons, missingField });
    }
  }
  return candidates.find((candidate) => candidate.missingField) ?? candidates[0];
}

async function executeRemindersCreate(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  if (typeof args.title !== 'string' || args.title.length === 0) {
    return { ok: false, error: 'title must be a non-empty string', code: 'INVALID_ARGS' };
  }

  const reminderTime = normalizeReminderCreateTime(schema.name, args);
  if (!reminderTime.ok) return reminderTime;
  const unrequestedNotes = omitUnrequestedReminderNotes(reminderTime.args);
  if (unrequestedNotes.dropped) ctx.logger.debug('reminders_create dropped notes', { reason: unrequestedNotes.reason });
  args = unrequestedNotes.args;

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
    return { ok: false, error: formatConnectorUnavailableMessage('reminders', 'create'), code: 'NOT_INITIALIZED' };
  }

  try {
    const result = await stoppableWhileWaiting(ctx.abortSignal, () => connector.execute('create_reminder', args));
    const reminder = result.data as CreatedReminder;
    return buildRemindersCreateSuccessResult(reminder, args, ctx);
  } catch (error) {
    if (!isAppleScriptFailure(error)) {
      const failure = `Reminders create failed: ${error instanceof Error ? error.message : String(error)}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, connectorNotFoundCode(error));
    }

    const described = describeAppleScriptFailure('Reminders', error, { timeoutContext: 'write' });
    ctx.logger.warn('reminders_create osascript failed', {
      connector: 'reminders',
      code: described.code,
      detail: appleScriptFailureLogDetail(error),
    });

    const permissionCode = appleScriptWriteFailureCode(error).code;
    if (permissionCode) {
      const permissionFailure = describeAppleScriptFailure('Reminders', error, { timeoutContext: 'write' });
      const failure = `${permissionFailure.message} Nothing was created. ${NO_BASH_NO_RETRY_GUIDANCE}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, permissionCode);
    }

    // The broad description can match user text echoed in the script; that is not a proven refusal.
    const failureCode = described.code === 'not_authorized' ? undefined : described.code;
    let items: CreatedReminder[];
    try {
      const listResult = await connector.execute('list_reminders', {
        list: args.list,
        limit: RECONCILE_LIMIT,
      });
      items = Array.isArray(listResult?.data) ? (listResult.data as CreatedReminder[]) : [];
    } catch (listError) {
      ctx.logger.warn('reminders_create reconcile list_reminders failed', {
        connector: 'reminders',
        detail: appleScriptFailureLogDetail(listError),
      });
      const failure = `${described.message} Creation could not be confirmed because listing reminders failed; do not retry blindly, ask the user to check the Reminders list. ${NO_BASH_NO_RETRY_GUIDANCE}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, failureCode, 'unconfirmed');
    }

    const matched = items.find((item) => matchesExpectedReminder(item, args));
    if (matched) {
      return buildRemindersCreateSuccessResult(matched, args, ctx, true);
    }

    const { reminders: copy } = getHostConnectorCopy(getHostUiLocale());
    const partial = described.code === 'timeout' ? findPartialReminder(items, args, copy) : undefined;
    if (partial) {
      const partialList = partial.item.list || String(args.list ?? '');
      const partialMessage = copy.partialCreated(partialList, partial.item.title, partial.reasons);
      const failure = `${described.message} ${partialMessage} ${NO_BASH_NO_RETRY_GUIDANCE}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, failureCode, 'partial', partialMessage);
    }

    if (items.length >= RECONCILE_LIMIT) {
      const failure = `${described.message} Creation could not be confirmed because the list returned ${RECONCILE_LIMIT} reminders (may be truncated); do not retry blindly, ask the user to check the Reminders list. ${NO_BASH_NO_RETRY_GUIDANCE}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, failureCode, 'unconfirmed');
    }

    if (described.code === 'timeout') {
      const uncertainMessage = copy.uncertainCreated;
      const failure = `${described.message} ${uncertainMessage} ${NO_BASH_NO_RETRY_GUIDANCE}`;
      return buildRemindersCreateFailureResult(failure, args, ctx, failureCode, 'uncertain', uncertainMessage);
    }

    const failure = `${described.message} Nothing was created. ${NO_BASH_RETRY_ONCE_GUIDANCE}`;
    return buildRemindersCreateFailureResult(failure, args, ctx, failureCode);
  }
}

class RemindersCreateHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeRemindersCreate(args, ctx, canUseTool, onProgress);
  }
}

export const remindersCreateModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new RemindersCreateHandler();
  },
};
