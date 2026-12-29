// ============================================================================
// Reminders (native ToolModule) Tests — P0-6.3 Batch 5
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const execMock = vi.fn();
const getMock = vi.fn();
const scriptMock = vi.hoisted(() => vi.fn());
const nativeInfo = vi.hoisted(() => vi.fn());
const configState = vi.hoisted(() => ({ language: 'zh' }));

vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: configState.language } }) }),
}));

vi.mock('../../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    get: getMock,
  }),
}));

vi.mock('../../../../../src/host/connectors/native/osascript', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/connectors/native/osascript')>(),
  runAppleScript: scriptMock,
}));

vi.mock('../../../../../src/host/connectors/native/passiveAutomation', () => ({
  readPassiveAutomationStatus: async () => 'unavailable',
  resetPassiveAutomationBridge: () => undefined,
}));

vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger(context: string, options?: Parameters<typeof actual.createLogger>[1]) {
      const created = actual.createLogger(context, options);
      if (context === 'NativeReminders') {
        const originalInfo = created.info.bind(created);
        created.info = (message: string, ...args: unknown[]) => {
          nativeInfo(message, ...args);
          originalInfo(message, ...args);
        };
      }
      return created;
    },
  };
});

import { remindersModule } from '../../../../../src/host/tools/modules/connectors/reminders';
import { formatConnectorNow, formatConnectorTime } from '../../../../../src/host/tools/modules/connectors/connectorTime';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../../../src/host/connectors/native/reminders';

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

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await remindersModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

beforeEach(() => {
  configState.language = 'zh';
  execMock.mockReset();
  getMock.mockReset();
  getMock.mockReturnValue({ execute: execMock });
});

describe('remindersModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(remindersModule.schema.name).toBe('reminders');
      expect(remindersModule.schema.category).toBe('mcp');
      expect(remindersModule.schema.permissionLevel).toBe('read');
      expect(remindersModule.schema.readOnly).toBe(true);
      expect(remindersModule.schema.allowInPlanMode).toBe(true);
      expect(remindersModule.schema.inputSchema.required).toEqual(['action']);
    });
  });

  describe('validation & errors', () => {
    it('rejects missing action', async () => {
      const result = await run({});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects unknown action', async () => {
      const result = await run({ action: 'wipe_everything' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const result = await run({ action: 'get_status' }, makeCtx(), denyAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when signal aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const result = await run({ action: 'get_status' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('get_status not_authorized carries System Settings guidance from detailCode', async () => {
      execMock.mockResolvedValue({
        data: { connected: false, errorCode: 'not_authorized', detailCode: 'automation_not_authorized', capabilities: [] },
      });
      const result = await run({ action: 'get_status' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('not_authorized');
        expect(result.error).toContain('System Settings');
        expect(result.error).not.toBe('Reminders access denied');
      }
    });

    it('returns unavailable status when get_status connector is missing', async () => {
      getMock.mockReturnValue(undefined);
      const result = await run({ action: 'get_status' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain(
          'Reminders is not connected on this computer, so reminders cannot be read.',
        );
        expect(result.meta?.modelGuidance).toContain('Connectors page');
        expect(result.output).not.toMatch(/connector:\s*(unavailable|connected|disconnected)/i);
        expect(result.output).not.toContain('Capabilities:');
        expect(result.meta).toMatchObject({
          status: {
            connected: false,
            unavailable: true,
            capabilities: [],
          },
        });
      }
    });

    it('returns NOT_INITIALIZED when data action connector is missing', async () => {
      getMock.mockReturnValue(undefined);
      const result = await run({ action: 'list_lists' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('NOT_INITIALIZED');
        expect(result.error).toContain('Reminders is not connected on this computer, so reminders cannot be read');
        expect(result.error).toContain('Connectors page');
        expect(result.error).not.toContain('connector is not available');
      }
    });

    it('returns a plain reason without the osascript command line', async () => {
      const script = Array.from({ length: 40 }, (_, i) => `set a${i} to ${i}`).join('\n');
      const raw = `Command failed: osascript -e tell application "Reminders"\n${script}\nend tell\nReminders got an error: Can't get mailbox "INBOX". (-1728)`;
      expect(raw.length).toBeGreaterThan(300);
      execMock.mockRejectedValue(Object.assign(new Error(raw), { code: 1 }));
      const ctx = makeCtx();
      const result = await run({ action: 'get_status' }, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toMatch(/osascript|Command failed|tell application|set a1 to|end tell/);
        expect(result.error).toContain('Reminders');
        expect(result.error).toContain('检查对应账户');
      }
      const warn = vi.mocked(ctx.logger.warn);
      expect(warn).toHaveBeenCalledTimes(1);
      const meta = warn.mock.calls[0][1] as { connector: string; code: string; detail: string };
      expect(meta).toMatchObject({ connector: 'reminders', code: 'not_found' });
      expect(meta.detail.length).toBeLessThanOrEqual(300);
      expect(meta.detail).toContain('-1728');
      expect(meta.detail).not.toContain('set a1 to');
    });

    it('uses list-specific guidance for list_reminders timeouts only', async () => {
      execMock.mockRejectedValue(Object.assign(new Error('Command failed: osascript -e tell application "Reminders"'), { killed: true }));
      const result = await run({ action: 'list_reminders' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/列表名称.*减少读取条数/);
        expect(result.error).not.toMatch(/osascript|tell application|Command failed/);
      }
      const lists = await run({ action: 'list_lists' });
      expect(lists.ok).toBe(false);
      if (!lists.ok) expect(lists.error).not.toMatch(/列表名称.*减少读取条数/);
    });

    it('shows the English read-timeout guidance in the failure card', async () => {
      configState.language = 'en';
      execMock.mockRejectedValue(Object.assign(
        new Error('Command failed: osascript -e tell application "Reminders"'),
        { code: 'ETIMEDOUT' },
      ));
      const result = await run({ action: 'list_reminders' });
      expect(result).toMatchObject({ ok: false, code: 'timeout' });
      if (result.ok) throw new Error('Expected a read timeout');
      expect(result.error).toContain('try a specific list name or a lower limit');
      expect(result.userMessage).toBe(result.error);
      expect(result.userMessage).not.toMatch(/Command failed|osascript|did not confirm the action/);
      expect(execMock).toHaveBeenCalledTimes(1);
    });

    it('keeps connector validation errors intact instead of rewriting to a retry hint', async () => {
      execMock.mockRejectedValue(new Error('list is required for get_reminder'));
      const result = await run({ action: 'get_status' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('list is required for get_reminder');
        expect(result.code).toBe('CONNECTOR_FAILED');
        expect(result.error).not.toContain('读取失败');
      }
    });
  });

  describe('actions happy path', () => {
    it('get_status formats connected status', async () => {
      execMock.mockResolvedValue({
        data: { connected: true, detail: 'EventKit OK', capabilities: ['read', 'write'] },
      });
      const result = await run({ action: 'get_status' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('Reminders is connected. EventKit OK.');
        expect(result.output).toContain('It supports read and write.');
        expect(result.output).not.toMatch(/connector:\s*(unavailable|connected|disconnected)/i);
        expect(result.output).not.toContain('Capabilities:');
        expect(result.meta).toMatchObject({
          action: 'get_status',
          connector: 'reminders',
          status: { connected: true, detail: 'EventKit OK', capabilities: ['read', 'write'] },
        });
        const artifact = result.meta?.artifact as { kind?: string; metadata?: Record<string, unknown> };
        expect(artifact.kind).toBe('text');
        expect(artifact.metadata?.action).toBe('get_status');
      }
    });

    it('get_status formats disconnected status and humanizes snake_case capabilities when connected', async () => {
      execMock.mockResolvedValueOnce({
        data: { connected: false, detail: 'Automation permission needed', capabilities: ['get_status', 'list_reminders'] },
      });
      const disconnected = await run({ action: 'get_status' });
      expect(disconnected.ok).toBe(true);
      if (disconnected.ok) {
        expect(disconnected.output).toContain(
          'Reminders is not connected right now, so reminders cannot be read.',
        );
        expect(disconnected.output).toContain('Automation permission needed.');
        expect(disconnected.meta?.modelGuidance).toContain('Connectors page');
        expect(disconnected.output).not.toMatch(/connector:\s*(unavailable|connected|disconnected)/i);
        expect(disconnected.output).not.toContain('Capabilities:');
      }

      execMock.mockResolvedValueOnce({
        data: { connected: true, detail: 'EventKit OK', capabilities: ['get_status', 'list_lists', 'list_reminders'] },
      });
      const connected = await run({ action: 'get_status' });
      expect(connected.ok).toBe(true);
      if (connected.ok) {
        expect(connected.output).toContain('It supports list lists and list reminders.');
        expect(connected.output).not.toContain('list_reminders');
        expect(connected.output).not.toContain('Capabilities:');
      }
    });

    it('list_lists formats list names', async () => {
      execMock.mockResolvedValue({ data: ['Inbox', 'Work', 'Home'] });
      const result = await run({ action: 'list_lists' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('可用提醒列表 (3)');
        expect(result.output).toContain('- Inbox');
        expect(result.output).toContain('- Work');
        expect(result.output).toContain('- Home');
      }
    });

    it('list_lists empty fallback', async () => {
      execMock.mockResolvedValue({ data: [] });
      const result = await run({ action: 'list_lists' });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).toBe('没有找到可访问的提醒列表。');
    });

    it('list_reminders formats reminders with completion state', async () => {
      execMock.mockResolvedValue({
        data: [
          { id: 'r1', list: 'Work', title: 'Ship PR', completed: false },
          { id: 'r2', list: 'Work', title: 'Deploy', completed: true },
        ],
      });
      const result = await run({ action: 'list_reminders', list: 'Work' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('提醒事项 (2)');
        expect(result.output).toContain('#r1 [Work] Ship PR');
        expect(result.output).toContain('#r2 [Work] Deploy (completed)');
        expect(result.meta).toMatchObject({
          action: 'list_reminders',
          connector: 'reminders',
          count: 2,
        });
        const artifact = result.meta?.artifact as { kind?: string; metadata?: Record<string, unknown> };
        expect(artifact.kind).toBe('text');
        expect(artifact.metadata?.count).toBe(2);
      }
    });

    it('list_reminders formats remindAtMs when present and 无提醒时间 when null or missing', async () => {
      const remindAtMs = Date.UTC(2026, 10, 9, 1, 0, 0); // 2026-11-09T01:00:00Z
      execMock.mockResolvedValue({
        data: [
          { id: 'r1', list: 'Work', title: 'Dated task', completed: false, remindAtMs },
          { id: 'r2', list: 'Work', title: 'Null task', completed: false, remindAtMs: null },
          { id: 'r3', list: 'Work', title: 'Missing task', completed: true },
        ],
      });
      const result = await run({ action: 'list_reminders', list: 'Work' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain(
          `- #r1 [Work] Dated task | 提醒时间：${formatConnectorTime(remindAtMs)}`,
        );
        expect(result.output).toContain('- #r2 [Work] Null task | 无提醒时间');
        expect(result.output).toContain('- #r3 [Work] Missing task (completed) | 无提醒时间');
      }
    });

    it('list_reminders prefixes the now line and tags due state computed by the host', async () => {
      const nowMs = Date.UTC(2026, 10, 16, 9, 0, 0);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(nowMs);
      try {
        execMock.mockResolvedValue({
          data: [
            { id: 'f1', list: 'Work', title: 'Future', completed: false, remindAtMs: nowMs + 2 * 3600_000 },
            { id: 'p1', list: 'Work', title: 'Past', completed: false, remindAtMs: nowMs - 3600_000 },
            { id: 'n1', list: 'Work', title: 'NoTime', completed: false, remindAtMs: null },
            { id: 'c1', list: 'Work', title: 'Done', completed: true, remindAtMs: nowMs - 3600_000 },
          ],
        });
        const result = await run({ action: 'list_reminders' });
        expect(result.ok).toBe(true);
        if (result.ok) {
          const lines = result.output.split('\n');
          expect(lines[0]).toBe(formatConnectorNow(nowMs));
          expect(lines.find((l) => l.includes('#f1'))).toMatch(/（未到点）$/);
          expect(lines.find((l) => l.includes('#p1'))).toMatch(/（已过点）$/);
          const none = lines.find((l) => l.includes('#n1')) ?? '';
          expect(none).toMatch(/无提醒时间$/);
          const done = lines.find((l) => l.includes('#c1')) ?? '';
          expect(done).not.toMatch(/（未到点）|（已过点）/);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ['Asia/Shanghai', '(UTC+8)'],
      ['America/Los_Angeles', '(UTC-8)'],
    ])('list_reminders due tags follow the instant under TZ=%s', async (tz, offset) => {
      const nowMs = Date.UTC(2026, 10, 16, 9, 0, 0);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(nowMs);
      vi.stubEnv('TZ', tz);
      try {
        execMock.mockResolvedValue({
          data: [
            { id: 'f1', list: 'Work', title: 'Future', completed: false, remindAtMs: nowMs + 3600_000 },
            { id: 'p1', list: 'Work', title: 'Past', completed: false, remindAtMs: nowMs - 3600_000 },
          ],
        });
        const result = await run({ action: 'list_reminders' });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output.split('\n')[0]).toContain(offset);
          expect(result.output).toMatch(/#f1 .*（未到点）/);
          expect(result.output).toMatch(/#p1 .*（已过点）/);
        }
      } finally {
        vi.unstubAllEnvs();
        vi.useRealTimers();
      }
    });

    it('list_reminders distinguishes reminders crossing local midnight', async () => {
      vi.stubEnv('TZ', 'Asia/Shanghai');
      try {
        // Asia/Shanghai is UTC+8:
        // 2026-11-09T15:30:00Z -> 2026-11-09 周一 23:30 (UTC+8)
        // 2026-11-09T16:30:00Z -> 2026-11-10 周二 00:30 (UTC+8)
        const beforeMidnightMs = Date.UTC(2026, 10, 9, 15, 30, 0);
        const afterMidnightMs = Date.UTC(2026, 10, 9, 16, 30, 0);
        execMock.mockResolvedValue({
          data: [
            { id: 'm1', list: 'Reminders', title: 'Late night', completed: false, remindAtMs: beforeMidnightMs },
            { id: 'm2', list: 'Reminders', title: 'Early morning', completed: false, remindAtMs: afterMidnightMs },
          ],
        });
        const result = await run({ action: 'list_reminders' });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output).toContain('- #m1 [Reminders] Late night | 提醒时间：2026-11-09 周一 23:30 (UTC+8)');
          expect(result.output).toContain('- #m2 [Reminders] Early morning | 提醒时间：2026-11-10 周二 00:30 (UTC+8)');
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('list_reminders prints date and offset in non-UTC local timezones (Asia/Shanghai and America/Los_Angeles)', async () => {
      const instantMs = Date.UTC(2026, 10, 10, 2, 15, 0); // 2026-11-10T02:15:00Z
      execMock.mockResolvedValue({
        data: [
          { id: 'tz1', list: 'Inbox', title: 'Cross-zone check', completed: false, remindAtMs: instantMs },
        ],
      });

      vi.stubEnv('TZ', 'Asia/Shanghai');
      try {
        const shanghai = await run({ action: 'list_reminders' });
        expect(shanghai.ok).toBe(true);
        if (shanghai.ok) {
          expect(shanghai.output).toContain('- #tz1 [Inbox] Cross-zone check | 提醒时间：2026-11-10 周二 10:15 (UTC+8)');
        }
      } finally {
        vi.unstubAllEnvs();
      }

      vi.stubEnv('TZ', 'America/Los_Angeles');
      try {
        const la = await run({ action: 'list_reminders' });
        expect(la.ok).toBe(true);
        if (la.ok) {
          expect(la.output).toContain('- #tz1 [Inbox] Cross-zone check | 提醒时间：2026-11-09 周一 18:15 (UTC-8)');
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('list_reminders empty fallback', async () => {
      execMock.mockResolvedValue({ data: [] });
      const result = await run({ action: 'list_reminders' });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).toBe('没有找到匹配的提醒。');
    });
  });

  describe('onProgress', () => {
    it('emits starting progress', async () => {
      execMock.mockResolvedValue({ data: [] });
      const onProgress = vi.fn();
      await run({ action: 'list_lists' }, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});

type StageReadiness = 'unchecked' | 'ready' | 'failed' | 'unavailable';

function installStageConnector(initial: { readiness: StageReadiness; detailCode?: string }) {
  const state = { readiness: initial.readiness, detailCode: initial.detailCode };
  const execute = vi.fn(async (_action: string, _payload?: Record<string, unknown>): Promise<{ data: unknown }> => ({ data: null }));
  const connector = {
    getCachedStatus: () => ({
      connected: state.readiness === 'ready',
      readiness: state.readiness,
      detailCode: state.detailCode,
      capabilities: [] as string[],
    }),
    execute,
  };
  getMock.mockReturnValue(connector);
  return { execute, state };
}

function logMeta(spy: ReturnType<typeof vi.fn>, message: string): Record<string, unknown> {
  const call = spy.mock.calls.find((entry) => entry[0] === message);
  expect(call, message).toBeTruthy();
  return call?.[1] as Record<string, unknown>;
}

function expectNonNegativeMs(meta: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    expect(typeof meta[key], key).toBe('number');
    expect(meta[key] as number).toBeGreaterThanOrEqual(0);
  }
}

describe('reminders stage timing through remindersModule', () => {
  it('logs readiness and stage ms for unchecked -> probe_access -> get_status', async () => {
    const { execute, state } = installStageConnector({ readiness: 'unchecked', detailCode: 'unchecked' });
    execute.mockImplementation(async (action: string) => {
      if (action === 'probe_access') {
        state.readiness = 'ready';
        state.detailCode = 'ready';
        return { data: { connected: true, readiness: 'ready', detailCode: 'ready', capabilities: [] } };
      }
      if (action === 'get_status') {
        state.readiness = 'ready';
        state.detailCode = 'ready';
        return {
          data: {
            connected: true,
            readiness: 'ready',
            detailCode: 'ready',
            detail: 'EventKit OK',
            capabilities: ['get_status', 'list_reminders'],
          },
        };
      }
      throw new Error(`unexpected ${action}`);
    });
    const ctx = makeCtx();
    const result = await run({ action: 'get_status' }, ctx);
    expect(result.ok).toBe(true);
    expect(execute.mock.calls.map((call) => call[0])).toEqual(['probe_access', 'get_status']);
    const meta = logMeta(vi.mocked(ctx.logger.info), 'reminders completed');
    expect(meta).toMatchObject({
      action: 'get_status',
      readinessBefore: 'unchecked',
      readinessAfter: 'ready',
      detailCodeAfter: 'ready',
    });
    expectNonNegativeMs(meta, ['probeMs', 'actionMs', 'formatMs', 'totalMs']);
    expect(meta.totalMs as number).toBeGreaterThanOrEqual(meta.probeMs as number);
    expect(vi.mocked(ctx.logger.warn)).not.toHaveBeenCalled();
  });

  it('logs stage ms when list_reminders times out after a successful probe', async () => {
    const { execute, state } = installStageConnector({ readiness: 'unchecked', detailCode: 'unchecked' });
    execute.mockImplementation(async (action: string) => {
      if (action === 'probe_access') {
        state.readiness = 'ready';
        state.detailCode = 'ready';
        return { data: { connected: true, readiness: 'ready', detailCode: 'ready', capabilities: [] } };
      }
      if (action === 'list_reminders') {
        throw Object.assign(new Error('Reminders timed out'), { killed: true });
      }
      throw new Error(`unexpected ${action}`);
    });
    const ctx = makeCtx();
    const result = await run({ action: 'list_reminders' }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('timeout');
      expect(result.error).toMatch(/列表名称.*减少读取条数/);
      expect(result.error).not.toMatch(/尚未开始读取/);
    }
    expect(execute.mock.calls.map((call) => call[0])).toEqual(['probe_access', 'list_reminders']);
    const meta = logMeta(vi.mocked(ctx.logger.warn), 'reminders connector failed');
    expect(meta).toMatchObject({
      connector: 'reminders',
      code: 'timeout',
      action: 'list_reminders',
      probingAccess: false,
      readinessBefore: 'unchecked',
      readinessAfter: 'ready',
      detailCodeAfter: 'ready',
    });
    expectNonNegativeMs(meta, ['probeMs', 'actionMs']);
    expect(vi.mocked(ctx.logger.info).mock.calls.some((call) => call[0] === 'reminders completed')).toBe(false);
  });

  it('reports access_probe timeout without running the requested action or implying denial or slow read', async () => {
    const cases = [
      { lang: 'zh', action: 'list_reminders', err: Object.assign(new Error('Command failed: osascript -e probe'), { killed: true }) },
      { lang: 'zh', action: 'list_lists', err: Object.assign(new Error('Command failed: osascript -e probe'), { code: 'ETIMEDOUT' }) },
      { lang: 'en', action: 'list_reminders', err: Object.assign(new Error('Command failed: osascript -e probe'), { killed: true }) },
      { lang: 'en', action: 'get_status', err: Object.assign(new Error('Command failed: osascript -e probe'), { code: 'ETIMEDOUT' }) },
    ] as const;

    for (const c of cases) {
      configState.language = c.lang;
      const { execute } = installStageConnector({ readiness: 'unchecked', detailCode: 'unchecked' });
      execute.mockImplementation(async (action: string) => {
        if (action === 'probe_access') throw c.err;
        throw new Error(`unexpected ${action}`);
      });
      const ctx = makeCtx();
      const result = await run({ action: c.action }, ctx);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected probe timeout');
      expect(result.code).toBe('timeout');
      expect(result.meta?.accessProbeDenied).toBeUndefined();
      expect(execute.mock.calls.map((call) => call[0])).toEqual(['probe_access']);
      expect(result.error).not.toMatch(/osascript|Command failed|tell application/);
      if (c.lang === 'zh') {
        expect(result.error).toContain('尚未开始读取');
        expect(result.error).toContain('授权提示');
        expect(result.error).toContain('系统设置 > 隐私与安全性 > 自动化');
        expect(result.error).not.toMatch(/未获授权|读取提醒超时/);
      } else {
        expect(result.error).toContain('before anything was read');
        expect(result.error).toContain('permission prompt');
        expect(result.error).toContain('System Settings > Privacy & Security > Automation');
        expect(result.error).not.toMatch(/access was denied|took too long to read/i);
        expect(result.userMessage).toBe(result.error);
      }
      const meta = logMeta(vi.mocked(ctx.logger.warn), 'reminders connector failed');
      expect(meta).toMatchObject({
        connector: 'reminders',
        code: 'timeout',
        action: c.action,
        probingAccess: true,
        actionMs: 0,
      });
    }
  });

  it('keeps generic timeout copy for non-list actions after a successful probe', async () => {
    const { execute, state } = installStageConnector({ readiness: 'unchecked', detailCode: 'unchecked' });
    execute.mockImplementation(async (action: string) => {
      if (action === 'probe_access') {
        state.readiness = 'ready';
        state.detailCode = 'ready';
        return { data: { connected: true, readiness: 'ready', detailCode: 'ready', capabilities: [] } };
      }
      if (action === 'list_lists') {
        throw Object.assign(new Error('Command failed: osascript -e lists'), { killed: true });
      }
      throw new Error(`unexpected ${action}`);
    });
    const result = await run({ action: 'list_lists' }, makeCtx());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('timeout');
      expect(result.error).toBe('Reminders 响应超时，请稍后重试。');
    }
    expect(execute.mock.calls.map((call) => call[0])).toEqual(['probe_access', 'list_lists']);
  });

  it('logs stage ms when probe_access fails not_authorized before the read', async () => {
    const { execute, state } = installStageConnector({ readiness: 'unchecked', detailCode: 'unchecked' });
    execute.mockImplementation(async (action: string) => {
      if (action === 'probe_access') {
        state.readiness = 'failed';
        state.detailCode = 'automation_not_authorized';
        throw Object.assign(
          new Error('Not authorized to send Apple events to Reminders. (-1743)'),
          { stderr: 'Not authorized (-1743)' },
        );
      }
      throw new Error(`unexpected ${action}`);
    });
    const ctx = makeCtx();
    const result = await run({ action: 'get_status' }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('not_authorized');
      expect(result.meta).toMatchObject({ accessProbeDenied: true });
    }
    expect(execute.mock.calls.map((call) => call[0])).toEqual(['probe_access']);
    const meta = logMeta(vi.mocked(ctx.logger.warn), 'reminders connector failed');
    expect(meta).toMatchObject({
      connector: 'reminders',
      code: 'not_authorized',
      action: 'get_status',
      probingAccess: true,
      actionMs: 0,
      readinessBefore: 'unchecked',
      readinessAfter: 'failed',
      detailCodeAfter: 'automation_not_authorized',
    });
    expectNonNegativeMs(meta, ['probeMs', 'actionMs']);
  });

  describe('remindersConnector list_reminders', () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      resetRemindersConnectorReadiness();
      scriptMock.mockReset();
      nativeInfo.mockClear();
      getMock.mockReturnValue(remindersConnector);
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', platformDescriptor);
      resetRemindersConnectorReadiness();
    });

    it.each([
      [{}, false],
      [{ list: 'Home' }, true],
    ])('logs scriptMs and parseMs for unchecked list_reminders %j', async (args, hasListFilter) => {
      scriptMock.mockImplementation(async (lines: string[]) => {
        const source = lines.join('\n');
        if (!source.includes('reminderIds')) return 'Home';
        return 'x-apple-reminder://R1|Home|Buy milk|false|Two bottles|2026-11-09T09:30:00';
      });
      const ctx = makeCtx();
      const result = await run({ action: 'list_reminders', ...args }, ctx);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.meta).toMatchObject({ action: 'list_reminders', count: 1 });
      expect(scriptMock).toHaveBeenCalledTimes(2);
      const completed = logMeta(vi.mocked(ctx.logger.info), 'reminders completed');
      expect(completed).toMatchObject({
        action: 'list_reminders',
        readinessBefore: 'unchecked',
        readinessAfter: 'ready',
        detailCodeAfter: 'ready',
      });
      expectNonNegativeMs(completed, ['probeMs', 'actionMs', 'formatMs', 'totalMs']);
      const native = logMeta(nativeInfo, 'Reminders list_reminders completed');
      expect(native).toMatchObject({
        hasListFilter,
        includeCompleted: false,
        limit: 20,
        count: 1,
      });
      expectNonNegativeMs(native, ['scriptMs', 'parseMs']);
      expect(await remindersConnector.getStatus()).toMatchObject({ connected: true, readiness: 'ready' });
    });
  });
});
