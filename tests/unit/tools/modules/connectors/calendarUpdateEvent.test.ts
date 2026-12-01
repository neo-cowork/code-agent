// ============================================================================
// CalendarUpdateEvent (native ToolModule) Tests — P0-6.3 Batch 6
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const execMock = vi.fn();
const getMock = vi.fn();

vi.mock('../../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    get: getMock,
  }),
}));

import { calendarUpdateEventModule } from '../../../../../src/host/tools/modules/connectors/calendarUpdateEvent';
import { CalendarFailure } from '../../../../../src/host/connectors/native/calendar';
import { formatConnectorTime } from '../../../../../src/host/tools/modules/connectors/connectorTime';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

const eventTarget = { calendar: 'Work', event_uid: 'evt-1' };
const validArgs = { ...eventTarget, title: 'Standup v2' };

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await calendarUpdateEventModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

beforeEach(() => {
  execMock.mockReset();
  getMock.mockReset();
  getMock.mockReturnValue({ execute: execMock });
});

describe('calendarUpdateEventModule (native)', () => {
  describe('schema', () => {
    it('documents that a start-only update keeps the duration', () => {
      expect(calendarUpdateEventModule.schema.description).toContain('keeps its duration');
    });

    it('has correct metadata', () => {
      expect(calendarUpdateEventModule.schema.name).toBe('calendar_update_event');
      expect(calendarUpdateEventModule.schema.category).toBe('mcp');
      expect(calendarUpdateEventModule.schema.permissionLevel).toBe('write');
      expect(calendarUpdateEventModule.schema.readOnly).toBe(false);
      expect(calendarUpdateEventModule.schema.allowInPlanMode).toBe(false);
      expect(calendarUpdateEventModule.schema.inputSchema.required).toEqual([
        'calendar',
        'event_uid',
      ]);
    });
  });

  describe('validation & errors', () => {
    it('rejects missing calendar', async () => {
      const result = await run({ event_uid: 'x' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects missing event_uid', async () => {
      const result = await run({ calendar: 'Work' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects empty event_uid string', async () => {
      const result = await run({ calendar: 'Work', event_uid: '' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it.each([
      { start_time: '2026-12-03 16:00' },
      { notes: 'Bring the agenda' },
      { title: '   ', start_ms: Number.NaN, end_ms: Number.POSITIVE_INFINITY },
    ])('rejects an ineffective update before canUseTool (%j)', async (fields) => {
      const canUseTool = vi.fn<CanUseToolFn>(allowAll);
      const result = await run({ ...eventTarget, ...fields }, makeCtx(), canUseTool);
      expect(canUseTool).not.toHaveBeenCalled();
      expect(getMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    });

    it('allows clearing the location as the only change', async () => {
      execMock.mockResolvedValue({ data: { uid: 'evt-1', calendar: 'Work', title: 'Standup' } });
      const args = { ...eventTarget, location: '' };
      expect(await run(args)).toMatchObject({ ok: true });
      expect(execMock).toHaveBeenCalledWith('update_event', args);
    });

    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const result = await run(validArgs, makeCtx(), denyAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when signal aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('returns NOT_INITIALIZED when connector missing', async () => {
      getMock.mockReturnValue(undefined);
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('NOT_INITIALIZED');
        expect(result.error).toContain('Calendar is not connected on this computer, so calendar events cannot be changed');
        expect(result.error).toContain('Connectors page');
        expect(result.error).not.toContain('connector is not available');
      }
    });

    it('passes the EventKit not_authorized code through (permission card) with plain copy only', async () => {
      const ctx = makeCtx();
      execMock.mockRejectedValue(new CalendarFailure('not_authorized'));
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('not_authorized');
        expect(result.error).toBe(new CalendarFailure('not_authorized').message);
        const failed = result as typeof result & { meta?: { failureReason?: string; artifact?: { metadata?: { failureReason?: string } } } };
        expect(failed.meta?.failureReason).toBe(result.error);
        expect(failed.meta?.artifact?.metadata?.failureReason).toBe(result.error);
      }
      expect(ctx.logger.warn).toHaveBeenCalledWith('calendar_update_event failed', { connector: 'calendar', code: 'not_authorized' });
    });

    it('wraps connector errors', async () => {
      execMock.mockRejectedValue(new Error('boom'));
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('Calendar update failed: boom');
      expect((result as { meta?: { artifact?: unknown } }).meta?.artifact).toMatchObject({
        role: 'receipt',
        metadata: { success: false, failureReason: expect.any(String) },
      });
    });
  });

  describe('happy path', () => {
    it('updates event and formats output', async () => {
      const before = {
        uid: 'evt-1',
        calendar: 'Work',
        title: 'Standup',
        startAtMs: 1699990000000,
        endAtMs: 1699991800000,
        location: 'Room 1',
        notes: 'Bring notes',
        url: 'https://example.test/original',
      };
      execMock.mockResolvedValueOnce({ data: before }).mockResolvedValueOnce({
        data: {
          uid: 'evt-1',
          calendar: 'Work',
          title: 'Standup v2',
          undoable: true,
          before,
          startAtMs: 1700000000000,
          endAtMs: 1700001800000,
          location: 'Zoom',
        },
      });
      const result = await run(validArgs);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('已更新日历事件：');
        expect(result.output).toContain('- [Work] Standup v2');
        expect(result.output).toContain('- uid: evt-1');
        expect(result.output).toContain('- 地点：Zoom');
        expect(result.meta).toMatchObject({
          action: 'update_event',
          connector: 'calendar',
          uid: 'evt-1',
          calendar: 'Work',
          title: 'Standup v2',
        });
        const artifact = result.meta?.artifact as {
          kind?: string;
          role?: string;
          name?: string;
          metadata?: Record<string, unknown>;
        };
        expect(artifact).toMatchObject({
          kind: 'text',
          role: 'receipt',
          name: `已更新日历事件：Standup v2（${formatConnectorTime(1700000000000)}）`,
        });
        expect(artifact.metadata?.action).toBe('update_event');
        expect(artifact.metadata).toMatchObject({ undoable: true, before });
      }
      expect(execMock).toHaveBeenNthCalledWith(1, 'get_event', validArgs);
      expect(execMock).toHaveBeenCalledWith('update_event', validArgs);
    });

    it('still updates but marks the receipt non-undoable when the before snapshot fails', async () => {
      execMock
        .mockRejectedValueOnce(new Error('event missing'))
        .mockResolvedValueOnce({
          data: {
            uid: 'evt-1',
            calendar: 'Work',
            title: 'Standup v2',
            startAtMs: 1700000000000,
            endAtMs: 1700001800000,
          },
        });
      const result = await run(validArgs);
      expect(result).toMatchObject({
        ok: true,
        meta: {
          undoable: false,
          undoUnavailableReason: expect.stringContaining('event missing'),
          artifact: {
            metadata: {
              undoable: false,
              undoUnavailableReason: expect.stringContaining('event missing'),
            },
          },
        },
      });
      expect(execMock).toHaveBeenNthCalledWith(2, 'update_event', validArgs);
    });

    it('emits starting progress', async () => {
      execMock.mockResolvedValue({
        data: { uid: 'evt-1', calendar: 'Work', title: 'x', startAtMs: 1, endAtMs: 2 },
      });
      const onProgress = vi.fn();
      await run(validArgs, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});
