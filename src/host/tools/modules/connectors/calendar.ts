// ============================================================================
// Calendar (P0-6.3 Batch 6 — connectors: native ToolModule rewrite)
// ============================================================================

import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { stripCalendarListUids } from '../../../../shared/utils/connectorReceiptText';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { normalizeCalendarListWindow } from '../../calendarEventTime';
import { getConnectorRegistry } from '../../../connectors';
import { isCalendarFailure } from '../../../connectors/native/calendar';
import { EnvBlockedError } from '../../../permissions/envAssist/EnvBlockedError';
import {
  buildCalendarFallbackParkError,
  CalendarAutoRecoveryFallbackParkError,
  clearCalendarAutoRecovery,
  getActiveCalendarAutoRecovery,
  isCalendarAutoRecoveryCurrent,
  markCalendarAutoRecoveryFenced,
} from '../../../runtime/calendarAutoRecovery';

class CalendarRecoveryCancelledError extends Error {
  constructor() {
    super('Calendar automatic recovery cancelled');
    this.name = 'CalendarRecoveryCancelledError';
  }
}
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { calendarSchema as schema } from './calendar.schema';
import { formatConnectorStatus, formatConnectorUnavailableMessage } from './connectorStatusText';
import type { NativeConnectorDetailCode } from '../../../../shared/ipc/types';
import { describeCalendarFailureForUser } from './appleScriptWriteFailure';
import { formatConnectorNow, formatConnectorTime } from './connectorTime';

type CalendarAction = 'get_status' | 'list_calendars' | 'list_events';

interface CalendarEvent {
  calendar: string;
  title: string;
  startAtMs: number | null;
  endAtMs: number | null;
  location?: string;
  uid?: string;
}

function formatEvent(event: CalendarEvent, copy: ReturnType<typeof getHostConnectorCopy>['calendar']): string {
  const start = event.startAtMs ? formatConnectorTime(event.startAtMs) : copy.unknownStart;
  const end = event.endAtMs ? formatConnectorTime(event.endAtMs) : copy.unknownEnd;
  const location = event.location ? ` | ${event.location}` : '';
  const uid = event.uid ? `\n  uid: ${event.uid}` : '';
  return `- [${event.calendar}] ${event.title}\n  ${start} -> ${end}${location}${uid}`;
}

function buildCalendarMeta(
  ctx: ToolContext,
  action: string,
  output: string,
  metadata: Record<string, unknown>,
  name: string,
  modelGuidance?: string,
): Record<string, unknown> {
  return {
    action,
    connector: 'calendar',
    ...metadata,
    ...(modelGuidance ? { modelGuidance } : {}),
    artifact: createVirtualArtifact({
      sourceTool: schema.name,
      kind: 'text',
      sessionId: ctx.sessionId,
      name,
      mimeType: 'text/markdown',
      contentLength: output.length,
      preview: stripCalendarListUids(output).slice(0, 500),
      metadata: {
        connector: 'calendar',
        action,
        ...metadata,
      },
    }),
  };
}

async function executeCalendar(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const action = args.action;
  if (typeof action !== 'string') {
    return { ok: false, error: 'action must be a string', code: 'INVALID_ARGS' };
  }
  const allowed: CalendarAction[] = ['get_status', 'list_calendars', 'list_events'];
  if (!allowed.includes(action as CalendarAction)) {
    return { ok: false, error: `Unsupported calendar action: ${action}`, code: 'INVALID_ARGS' };
  }

  let connectorArgs = args;
  if (action === 'list_events') {
    const window = normalizeCalendarListWindow(args);
    if (!window.ok) return window;
    connectorArgs = window.args;
  }

  // Ask about the normalized window the connector will actually read.
  const permit = await canUseTool(schema.name, connectorArgs);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const locale = getHostUiLocale();
  const catalog = getHostConnectorCopy(locale);
  const { separator, calendar: copy } = catalog;
  const connector = getConnectorRegistry().get('calendar');
  if (!connector) {
    if (action === 'get_status') {
      const status = {
        connected: false,
        detail: 'Calendar connector is not configured in this runtime.',
        capabilities: [] as string[],
        unavailable: true,
      };
      const { output, guidance } = formatConnectorStatus('calendar', status);
      return {
        ok: true,
        output,
        meta: buildCalendarMeta(ctx, action, output, { status }, copy.read.status, guidance),
      };
    }
    return { ok: false, error: formatConnectorUnavailableMessage('calendar', 'read'), code: 'NOT_INITIALIZED' };
  }

  const recoveryRunId = ctx.runId;
  const autoRecovery = getActiveCalendarAutoRecovery(recoveryRunId);
  try {
    let result: Awaited<ReturnType<typeof connector.execute>>;
    if (autoRecovery && recoveryRunId) {
      if (ctx.abortSignal.aborted || autoRecovery.signal.aborted || autoRecovery.released) {
        return { ok: false, error: 'aborted', code: 'ABORTED' };
      }
      if (!isCalendarAutoRecoveryCurrent(autoRecovery)) {
        throw new CalendarAutoRecoveryFallbackParkError(autoRecovery.currentToolCallId, 'timeout');
      }
      const readPromise = connector.execute(action, connectorArgs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onCancelled: (() => void) | undefined;
      const timeoutOrCancelPromise = new Promise<never>((_resolve, reject) => {
        onCancelled = () => {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          reject(new CalendarRecoveryCancelledError());
        };
        ctx.abortSignal.addEventListener('abort', onCancelled, { once: true });
        autoRecovery.signal.addEventListener('abort', onCancelled, { once: true });
        timer = setTimeout(() => {
          timer = undefined;
          if (!isCalendarAutoRecoveryCurrent(autoRecovery) || ctx.abortSignal.aborted) {
            reject(new CalendarRecoveryCancelledError());
            return;
          }
          markCalendarAutoRecoveryFenced(recoveryRunId);
          ctx.logger.warn('Calendar automatic recovery read timed out', {
            runId: recoveryRunId,
            sessionId: ctx.sessionId,
            action,
            timeoutMs: autoRecovery.timeoutMs,
          });
          reject(buildCalendarFallbackParkError({
            runId: recoveryRunId,
            toolCallId: autoRecovery.currentToolCallId,
            reason: 'timeout',
          }));
        }, autoRecovery.timeoutMs);
        timer.unref?.();
      });
      void readPromise.catch(() => undefined);
      autoRecovery.pendingReads++;
      try {
        result = await Promise.race([readPromise, timeoutOrCancelPromise]);
      } finally {
        autoRecovery.pendingReads--;
        if (timer) clearTimeout(timer);
        if (onCancelled) {
          ctx.abortSignal.removeEventListener('abort', onCancelled);
          autoRecovery.signal.removeEventListener('abort', onCancelled);
        }
      }
      if (ctx.abortSignal.aborted || autoRecovery.signal.aborted || autoRecovery.released) {
        return { ok: false, error: 'aborted', code: 'ABORTED' };
      }
      if (!isCalendarAutoRecoveryCurrent(autoRecovery)) {
        throw new CalendarAutoRecoveryFallbackParkError(autoRecovery.currentToolCallId, 'timeout');
      }
      // Clearing aborts the shared signal, so let sibling reads finish first.
      if (autoRecovery.pendingReads === 0) clearCalendarAutoRecovery(recoveryRunId);
    } else {
      result = await connector.execute(action, connectorArgs);
    }
    ctx.logger.debug('calendar', { action });

    if (action === 'get_status') {
      const status = result.data as { connected: boolean; detail?: string; detailCode?: NativeConnectorDetailCode; capabilities: string[] };
      const { output, guidance } = formatConnectorStatus('calendar', status);
      return {
        ok: true,
        output,
        meta: buildCalendarMeta(ctx, action, output, { status }, copy.read.status, guidance),
      };
    }

    if (action === 'list_calendars') {
      const calendars = result.data as string[];
      const output = calendars.length > 0
        ? `${copy.read.collections} (${calendars.length})${separator.trimEnd()}\n- ${calendars.join('\n- ')}`
        : copy.read.emptyCollections;
      return {
        ok: true,
        output,
        meta: buildCalendarMeta(ctx, action, output, { count: calendars.length, calendars }, copy.read.collections),
      };
    }

    // list_events
    const events = result.data as CalendarEvent[];
    const baseOutput = events.length > 0
      ? `${copy.read.items} (${events.length})${separator.trimEnd()}\n${events.map((event) => formatEvent(event, copy)).join('\n')}`
      : copy.read.emptyItems;
    const output = `${formatConnectorNow(undefined, undefined, locale)}\n${baseOutput}`;
    return {
      ok: true,
      output,
      meta: buildCalendarMeta(ctx, action, output, { count: events.length, events }, copy.read.items),
    };
  } catch (error) {
    if (error instanceof CalendarRecoveryCancelledError) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }
    if (error instanceof EnvBlockedError) throw error;
    // EventKit 失败带机器码（not_authorized 走授权卡 / 停车续做）；文案不含原生细节
    const calendarFailure = isCalendarFailure(error);
    ctx.logger.warn('calendar connector failed', {
      connector: 'calendar',
      code: calendarFailure ? error.code : 'connector_error',
    });
    if (
      autoRecovery
      && ctx.runId
      && isCalendarAutoRecoveryCurrent(autoRecovery)
      && !ctx.abortSignal.aborted
      && (!calendarFailure || (error.code !== 'not_authorized' && error.code !== 'not_found'))
    ) {
      markCalendarAutoRecoveryFenced(ctx.runId);
      ctx.logger.warn('Calendar automatic recovery read failed', {
        runId: ctx.runId,
        sessionId: ctx.sessionId,
        action,
        code: calendarFailure ? error.code : 'connector_error',
      });
      throw buildCalendarFallbackParkError({
        runId: ctx.runId,
        toolCallId: autoRecovery.currentToolCallId,
        reason: 'failed',
      });
    }
    // Preserve the requested local day even when the desktop bridge is absent.
    const { from_ms: from, to_ms: to } = connectorArgs;
    const singleDay = action === 'list_events' && calendarFailure && error.code === 'unavailable'
      && typeof from === 'number' && typeof to === 'number'
      && Number.isFinite(new Date(from).getTime()) && new Date(from).toDateString() === new Date(to).toDateString();
    return {
      ok: false,
      ...(singleDay ? { meta: { calendarQueryDate: new Date(from).toLocaleDateString('sv-SE') } } : {}),
      error: calendarFailure
        ? error.message
        : `Calendar connector failed: ${error instanceof Error ? error.message : String(error)}`,
      code: calendarFailure ? error.code : 'CONNECTOR_FAILED',
      ...(locale === 'en' ? { userMessage: describeCalendarFailureForUser(copy, separator, error) } : {}),
    };
  }
}

class CalendarHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeCalendar(args, ctx, canUseTool, onProgress);
  }
}

export const calendarModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new CalendarHandler();
  },
};
