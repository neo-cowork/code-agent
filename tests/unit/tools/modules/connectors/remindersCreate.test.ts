// ============================================================================
// RemindersCreate (native ToolModule) Tests — P0-6.3 Batch 5
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfirmationGate } from '../../../../../src/host/agent/confirmationGate';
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

import { remindersCreateModule } from '../../../../../src/host/tools/modules/connectors/remindersCreate';
import { formatConnectorTime } from '../../../../../src/host/tools/modules/connectors/connectorTime';
import { getConfigService } from '../../../../../src/host/services/core/configService';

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

const validArgs = { list: 'Work', title: 'Ship PR' };

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await remindersCreateModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
  execMock.mockReset();
  getMock.mockReset();
  getMock.mockReturnValue({ execute: execMock });
});

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('remindersCreateModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(remindersCreateModule.schema.name).toBe('reminders_create');
      expect(remindersCreateModule.schema.category).toBe('mcp');
      expect(remindersCreateModule.schema.permissionLevel).toBe('write');
      expect(remindersCreateModule.schema.readOnly).toBe(false);
      expect(remindersCreateModule.schema.allowInPlanMode).toBe(false);
      expect(remindersCreateModule.schema.inputSchema.required).toEqual(['title']);
    });
  });

  describe('validation & errors', () => {
    it('allows missing list and passes it through to the connector', async () => {
      execMock.mockResolvedValue({
        data: { id: 'r-default', list: '提醒事项', title: 'x', completed: false },
      });
      const result = await run({ title: 'x' });
      expect(result.ok).toBe(true);
      expect(execMock).toHaveBeenCalledWith('create_reminder', { title: 'x' });
    });

    it('rejects missing title', async () => {
      const result = await run({ list: 'Work' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('allows an empty list string and passes it through to the connector', async () => {
      execMock.mockResolvedValue({
        data: { id: 'r-default', list: '提醒事项', title: 'x', completed: false },
      });
      const result = await run({ list: '', title: 'x' });
      expect(result.ok).toBe(true);
      expect(execMock).toHaveBeenCalledWith('create_reminder', { list: '', title: 'x' });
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
        expect(result.error).toContain('Reminders is not connected on this computer, so reminders cannot be created');
        expect(result.error).toContain('Connectors page');
        expect(result.error).not.toContain('connector is not available');
      }
    });

    it('wraps connector errors', async () => {
      execMock.mockRejectedValue(new Error('boom'));
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('Reminders create failed: boom');
      expect((result as { meta?: { artifact?: unknown } }).meta?.artifact).toMatchObject({
        role: 'receipt',
        metadata: { success: false, failureReason: expect.any(String) },
      });
    });

    it('tags unknown reminder list errors with code not_found', async () => {
      execMock.mockRejectedValue(
        new Error('No reminder list named "UnknownList". Available lists: Reminders. Omit list to use the default list.'),
      );
      const result = await run({ ...validArgs, list: 'UnknownList' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('not_found');
        expect(result.error).toContain('No reminder list named "UnknownList"');
      }
    });

    it('sanitizes osascript timeout and reports uncertain outcome without retry-once guidance when list is empty', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({ data: [] });

      const ctx = makeCtx();
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain('osascript -e');
        expect(result.error).not.toContain('make new reminder');
        expect(result.error).not.toContain('Nothing was created.');
        expect(result.error).not.toMatch(/at most retry reminders_create once/i);
        expect(result.error).toContain('创建结果尚不确定');
        expect(result.error).toMatch(/写入可能稍后才生效/);
        expect(result.error).toMatch(/do not retry reminders_create blindly/i);
        expect(result.error).toMatch(/do not work around this by running osascript|Bash/i);
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒结果不确定：Ship PR');
        expect(artifact?.name).not.toContain('创建提醒失败');
        expect(artifact?.preview).toContain('创建提醒结果不确定：Ship PR');
        expect(artifact?.preview).toContain('创建结果尚不确定');
        expect(artifact?.preview).toContain('写入可能稍后才生效');
        expect(artifact?.preview).toContain('不要盲目重试');
        expect(artifact?.preview).not.toContain('创建提醒失败');
      }
      expect(ctx.logger.warn).toHaveBeenCalledWith(
        'reminders_create osascript failed',
        expect.objectContaining({ connector: 'reminders', code: 'timeout' }),
      );
    });

    it('reconciles to ok:true when create times out on osascript but list_reminders finds a matching reminder', async () => {
      const remindAtMs = 1_800_000_000_000;
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({
          data: [
            {
              id: 'r-reconciled',
              list: 'Work',
              title: 'Ship PR',
              completed: false,
              notes: 'check gates',
              remindAtMs: remindAtMs + 30_000,
            },
          ],
        });

      const result = await run({
        list: 'Work',
        title: '  Ship PR  ',
        notes: 'check gates',
        remind_at_ms: remindAtMs,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('- [Work] Ship PR');
        expect(result.output).toContain('already exists');
        expect(result.meta).toMatchObject({
          action: 'create_reminder',
          connector: 'reminders',
          id: 'r-reconciled',
          undoable: true,
          list: 'Work',
          title: 'Ship PR',
          completed: false,
        });
      }
      const createCalls = execMock.mock.calls.filter((c) => c[0] === 'create_reminder');
      expect(createCalls).toHaveLength(1);
      expect(execMock).toHaveBeenCalledWith('list_reminders', { list: 'Work', limit: 200 });
    });

    it('reconciles titles and notes after list_reminders sanitizes line delimiters', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({
          data: [
            {
              id: 'r-sanitized',
              list: 'Work',
              title: 'Ship PR urgent today',
              completed: false,
              notes: 'line 1 line 2 line 3 line 4 detail',
            },
          ],
        });

      const result = await run({
        list: 'Work',
        title: '  Ship\nPR\turgent|today  ',
        notes: '  line 1\rline 2\nline 3\tline 4|detail  ',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('- [Work] Ship PR urgent today');
        expect(result.meta).toMatchObject({ id: 'r-sanitized' });
      }
      const createCalls = execMock.mock.calls.filter((call) => call[0] === 'create_reminder');
      expect(createCalls).toHaveLength(1);
    });

    it('returns ok:false unconfirmed when reconcile list_reminders also rejects', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      const listError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to get every reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockRejectedValueOnce(listError);

      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/could not be confirmed/i);
        expect(result.error).toMatch(/do not retry blindly/i);
        expect(result.error).toMatch(/check the Reminders list/i);
        expect(result.error).toMatch(/Do not work around this by running osascript/i);
        expect(result.error).not.toContain('osascript -e');
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒未确认：Ship PR');
        expect(artifact?.preview).toContain('创建提醒未确认：Ship PR');
        expect(artifact?.preview).not.toContain('创建提醒失败');
      }
    });

    it('returns ok:false uncertain outcome when timeout reconcile list_reminders finds no matching item', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({
          data: [
            { id: 'r-other', list: 'Work', title: 'Other task', completed: false },
            { id: 'r-done', list: 'Work', title: 'Ship PR', completed: true },
          ],
        });

      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain('Nothing was created.');
        expect(result.error).not.toMatch(/at most retry reminders_create once/i);
        expect(result.error).toContain('创建结果尚不确定');
        expect(result.error).toMatch(/do not retry reminders_create blindly/i);
        expect(result.error).toMatch(/Do not work around this by running osascript/i);
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒结果不确定：Ship PR');
        expect(artifact?.preview).toContain('创建提醒结果不确定：Ship PR');
        expect(artifact?.preview).not.toContain('创建提醒失败');
      }
    });

    it('does not turn a confirmed non-timeout failure into a partial write for an older namesake', async () => {
      execMock.mockRejectedValueOnce(Object.assign(new Error('Command failed: osascript'), {
        stderr: 'Reminders got an error: unknown failure (-10000)',
      })).mockResolvedValueOnce({ data: [{ id: 'older', list: 'Work', title: 'Ship PR', completed: false }] });
      const result = await run({ ...validArgs, notes: 'new report', remind_at_ms: 1_800_000_000_000 });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.meta?.createOutcome).toBeUndefined();
        expect(result.error).toContain('Nothing was created.');
      }
    });

    it('returns ok:false Nothing was created on non-timeout failure when reconcile finds no matching item', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { stderr: 'Reminders got an error: unknown failure (-10000)' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({ data: [] });

      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('Nothing was created.');
        expect(result.error).toMatch(/at most retry reminders_create once/i);
        expect(result.error).toMatch(/Do not work around this by running osascript/i);
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒失败：Ship PR');
      }
    });

    it.each([
      ['zh', { remindAtMs: null, notes: undefined }, ['缺少提醒时间', '缺少备注'], '创建结果未完全确认', '不要重复创建或直接重试', '创建提醒未确认：Ship PR', '创建提醒失败'],
      ['en', { remindAtMs: null, notes: undefined }, ['missing reminder time', 'missing notes'], 'Creation could not be fully confirmed', 'do not retry or create a duplicate', 'Reminder creation unconfirmed: Ship PR', 'Could not create reminder'],
      ['zh', { remindAtMs: null, notes: 'bring Q3 slides' }, ['缺少提醒时间'], '创建结果未完全确认', '不要重复创建或直接重试', '创建提醒未确认：Ship PR', '创建提醒失败'],
      ['en', { remindAtMs: 1_800_000_000_000, notes: '' }, ['missing notes'], 'Creation could not be fully confirmed', 'do not retry or create a duplicate', 'Reminder creation unconfirmed: Ship PR', 'Could not create reminder'],
    ] as const)('reports partial same-title reminder in %s without Nothing was created (%j)', async (locale, partialFields, expectedReasons, heading, noRetry, expectedArtifactName, forbiddenFailurePrefix) => {
      const config = getConfigService();
      const orig = config.getSettings.bind(config);
      vi.spyOn(config, 'getSettings').mockImplementation(() => ({
        ...orig(),
        ui: { ...orig().ui, language: locale },
      }));
      const remindAtMs = 1_800_000_000_000;
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({
          data: [
            {
              id: 'r-partial',
              list: 'Work',
              title: 'Ship PR',
              completed: false,
              ...partialFields,
            },
          ],
        });

      const result = await run({
        list: 'Work',
        title: 'Ship PR',
        notes: 'bring Q3 slides',
        remind_at_ms: remindAtMs,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain('Nothing was created.');
        expect(result.error).not.toMatch(/at most retry reminders_create once/i);
        expect(result.error).not.toMatch(/Please try again later|请稍后重试/i);
        expect(result.error).toContain(heading);
        expect(result.error).toContain(noRetry);
        expect(result.error).toContain('Work');
        expect(result.error).toContain('Ship PR');
        expect(result.userMessage).toContain(heading);
        expect(result.userMessage).toContain(noRetry);
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe(expectedArtifactName);
        expect(artifact?.name).not.toContain(forbiddenFailurePrefix);
        expect(artifact?.preview).toContain(expectedArtifactName);
        expect(artifact?.preview).toContain(heading);
        expect(artifact?.preview).toContain('Work');
        expect(artifact?.preview).toContain('Ship PR');
        expect(artifact?.preview).toContain(noRetry);
        expect(artifact?.preview).not.toContain(forbiddenFailurePrefix);
        expect(artifact?.preview).not.toContain('Nothing was created');
        for (const reason of expectedReasons) {
          expect(result.error).toContain(reason);
          expect(result.userMessage).toContain(reason);
          expect(artifact?.preview).toContain(reason);
        }
        if (locale === 'en') {
          expect(result.error).not.toMatch(/\p{Script=Han}/u);
          expect(result.userMessage).not.toMatch(/\p{Script=Han}/u);
          expect(artifact?.name).not.toMatch(/\p{Script=Han}/u);
          expect(artifact?.preview).not.toMatch(/\p{Script=Han}/u);
        }
      }
      expect(execMock.mock.calls.filter((call) => call[0] === 'create_reminder')).toHaveLength(1);
      expect(execMock.mock.calls.filter((call) => call[0] === 'list_reminders')).toHaveLength(1);
    });

    it('reports uncertain timeout outcome in English without Nothing was created or Han chars', async () => {
      const config = getConfigService();
      const orig = config.getSettings.bind(config);
      vi.spyOn(config, 'getSettings').mockImplementation(() => ({
        ...orig(),
        ui: { ...orig().ui, language: 'en' },
      }));
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({ data: [] });

      const result = await run({ ...validArgs, remind_at_ms: 1_800_000_000_000 });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain('Nothing was created.');
        expect(result.error).not.toMatch(/at most retry reminders_create once/i);
        expect(result.error).not.toMatch(/Please try again later/i);
        expect(result.error).toContain('Creation outcome is uncertain');
        expect(result.error).toContain('may still finish late');
        expect(result.error).toMatch(/do not retry blindly/i);
        expect(result.userMessage).toContain('Creation outcome is uncertain');
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('Reminder creation uncertain: Ship PR');
        expect(artifact?.name).not.toContain('Could not create reminder');
        expect(artifact?.preview).toContain('Reminder creation uncertain: Ship PR');
        expect(artifact?.preview).toContain('Creation outcome is uncertain');
        expect(artifact?.preview).toContain('may still finish late');
        expect(artifact?.preview).toMatch(/do not retry blindly/i);
        expect(artifact?.preview).not.toContain('Could not create reminder');
        expect(artifact?.preview).not.toContain('Nothing was created');
        expect(result.error).not.toMatch(/\p{Script=Han}/u);
        expect(result.userMessage).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.name).not.toMatch(/\p{Script=Han}/u);
        expect(artifact?.preview).not.toMatch(/\p{Script=Han}/u);
      }
    });

    it('prefers a missing-field same-title partial item over a mismatched-time item', async () => {
      const remindAtMs = 1_800_000_000_000;
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({
          data: [
            { id: 'r-diff', list: 'Work', title: 'Ship PR', completed: false, remindAtMs: remindAtMs + 3_600_000 },
            { id: 'r-missing', list: 'Work', title: 'Ship PR', completed: false, remindAtMs: null },
          ],
        });

      const result = await run({ list: 'Work', title: 'Ship PR', remind_at_ms: remindAtMs });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('缺少提醒时间');
        expect(result.error).not.toContain('Nothing was created.');
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒未确认：Ship PR');
        expect(artifact?.preview).toContain('缺少提醒时间');
      }
    });

    it('treats 200 items without a match as unconfirmed due to possible truncation', async () => {
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      const manyItems = Array.from({ length: 200 }, (_, idx) => ({
        id: `r-${idx}`,
        list: 'Work',
        title: `Item ${idx}`,
        completed: false,
      }));
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockResolvedValueOnce({ data: manyItems });

      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/could not be confirmed/i);
        expect(result.error).toMatch(/do not retry blindly/i);
        expect(result.error).toMatch(/check the Reminders list/i);
        expect(result.error).toMatch(/Do not work around this by running osascript/i);
        expect(result.error).not.toContain('Nothing was created.');
        expect(result.meta?.createOutcome).toBe('unconfirmed');
        expect(result.userMessage).toContain('创建结果未确认');
        expect(result.userMessage).toContain('提醒事项');
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('创建提醒未确认：Ship PR');
        expect(artifact?.preview).toContain('创建提醒未确认：Ship PR');
        expect(artifact?.preview).toContain('创建结果未确认');
        expect(artifact?.preview).not.toContain('创建提醒失败');
      }
    });

    it('returns English unconfirmed userMessage and createOutcome=unconfirmed when reconcile list fails after timeout', async () => {
      const config = getConfigService();
      const orig = config.getSettings.bind(config);
      vi.spyOn(config, 'getSettings').mockImplementation(() => ({
        ...orig(),
        ui: { ...orig().ui, language: 'en' },
      }));
      const osascriptError = Object.assign(
        new Error('Command failed: osascript -e \'tell application "Reminders" to make new reminder\''),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock
        .mockRejectedValueOnce(osascriptError)
        .mockRejectedValueOnce(osascriptError);

      const result = await run({ ...validArgs, remind_at_ms: 1_800_000_000_000, notes: 'attach deck' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.meta?.createOutcome).toBe('unconfirmed');
        expect(result.userMessage).toContain('Creation result is unconfirmed');
        expect(result.userMessage).toContain('check Reminders first');
        expect(result.userMessage).toContain('do not retry blindly');
        expect(result.userMessage).not.toMatch(/\p{Script=Han}/u);
        const artifact = result.meta?.artifact as { name?: string; preview?: string } | undefined;
        expect(artifact?.name).toBe('Reminder creation unconfirmed: Ship PR');
        expect(artifact?.preview).toContain('Creation result is unconfirmed');
        expect(artifact?.preview).not.toContain('Could not create reminder');
        expect(artifact?.preview).not.toMatch(/\p{Script=Han}/u);
      }
    });
  });

  describe('happy path', () => {
    it('creates reminder and formats output', async () => {
      execMock.mockResolvedValue({
        data: { id: 'r-created', list: 'Work', title: 'Ship PR', completed: false },
      });
      const result = await run(validArgs);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('已创建提醒：');
        expect(result.output).toContain('- [Work] Ship PR');
        expect(result.output).not.toContain('(completed)');
        expect(result.meta?.previewItem).toMatchObject({
          kind: 'reminder',
          title: 'Ship PR',
          subtitle: 'Work',
          status: 'ready',
        });
        expect(result.meta).toMatchObject({
          action: 'create_reminder',
          connector: 'reminders',
          id: 'r-created',
          undoable: true,
          list: 'Work',
          title: 'Ship PR',
          completed: false,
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
          name: '已创建提醒：Ship PR',
        });
        expect(artifact.metadata?.action).toBe('create_reminder');
        expect(artifact.metadata).toMatchObject({
          id: 'r-created',
          undoable: true,
        });
      }
      expect(execMock).toHaveBeenCalledWith('create_reminder', validArgs);
    });

    it('formats remind_at with the connector time helper', async () => {
      const remindAtMs = Date.UTC(2026, 10, 9, 1, 0);
      execMock.mockResolvedValue({
        data: { id: 'r-time', list: 'Work', title: 'Ship PR', completed: false, remindAtMs },
      });
      const result = await run({ ...validArgs, remind_at_ms: remindAtMs });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const preview = result.meta?.previewItem as { content?: { text?: string; summary?: string } };
        expect(preview.content?.text).toContain(`提醒时间：${formatConnectorTime(remindAtMs)}`);
        expect(preview.content?.summary).toContain(formatConnectorTime(remindAtMs));
      }
    });

    it('marks the receipt non-undoable when create returns no id', async () => {
      execMock.mockResolvedValue({
        data: { list: 'Work', title: 'Ship PR', completed: false },
      });
      const result = await run(validArgs);
      expect(result).toMatchObject({
        ok: true,
        meta: {
          undoable: false,
          undoUnavailableReason: expect.stringContaining('stable id'),
          artifact: {
            metadata: {
              undoable: false,
              undoUnavailableReason: expect.stringContaining('stable id'),
            },
          },
        },
      });
    });

    it('emits starting progress', async () => {
      execMock.mockResolvedValue({ data: { list: 'Work', title: 'x', completed: false } });
      const onProgress = vi.fn();
      await run(validArgs, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});

// Epoch-only sessions retain their original input contract and receipt behavior.
describe('reminder time receipt contract', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    ['2026-11-16T23:30:00-08:00', '2026-11-17T09:00:00-08:00', '明天，周二'],
    ['2026-11-16T23:30:00-08:00', '2026-11-18T09:00:00-08:00', '后天，周三'],
    ['2026-11-16T23:30:00-08:00', '2026-11-16T23:45:00-08:00', '今天，周一'],
    ['2026-11-16T23:30:00-08:00', '2026-11-19T09:00:00-08:00', '周四'],
    ['2026-11-16T22:00:00-08:00', '2026-11-17T09:00:00-08:00', '明天，周二'],
    ['2026-12-31T23:30:00-08:00', '2027-01-01T09:00:00-08:00', '明天，周五'],
    ['2028-02-28T23:30:00-08:00', '2028-03-01T09:00:00-08:00', '后天，周三'],
  ])('public execute uses local calendar dates: now %s target %s → %s', async (now, target, day) => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.setSystemTime(new Date(now));
    const remindAtMs = Date.parse(target);
    execMock.mockResolvedValue({ data: {
      id: 'relative', list: 'Work', title: 'Call customer', completed: false, remindAtMs,
    } });
    const result = await run({ title: 'Call customer', remind_at_ms: remindAtMs });
    const weekday = day.slice(-2);
    const context = day.slice(0, -2);
    const receipt = `提醒时间：${target.slice(0, 10)} ${weekday} ${target.slice(11, 16)} (UTC-8)（${context}America/Los_Angeles）`;
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining(receipt) });
    expect(result.meta?.previewItem).toMatchObject({ content: {
      text: expect.stringContaining(receipt), summary: expect.stringContaining(receipt.slice('提醒时间：'.length)),
    } });
  });

  it('keeps past read-back calendar dates absolute', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.setSystemTime(new Date('2026-11-16T23:30:00-08:00'));
    execMock.mockResolvedValue({ data: {
      id: 'past', list: 'Work', title: 'Call customer', completed: false,
      remindAtMs: Date.parse('2026-11-15T09:00:00-08:00'),
    } });
    expect(await run({ title: 'Call customer' })).toMatchObject({
      ok: true, output: expect.stringContaining('提醒时间：2026-11-15 周日 09:00 (UTC-8)（America/Los_Angeles）'),
    });
  });

  it.each([
    ['Asia/Shanghai', '2026-11-08T23:30:00+08:00', '2026-11-09T09:00:00+08:00', '2026-11-09 09:00', '周一', 'UTC+8', '明天'],
    ['Asia/Shanghai', '2026-11-09T00:30:00+08:00', '2026-11-11T14:00:00+08:00', '2026-11-11 14:00', '周三', 'UTC+8', '后天'],
    ['America/Los_Angeles', '2026-03-07T23:30:00-08:00', '2026-03-08T09:00:00-07:00', '2026-03-08 09:00', '周日', 'UTC-7', '明天'],
    ['America/Los_Angeles', '2026-10-31T23:30:00-07:00', '2026-11-02T14:00:00-08:00', '2026-11-02 14:00', '周一', 'UTC-8', '后天'],
  ])('legacy ms without remind_at_local: %s fixed now %s gives approval and read-back receipt %s', async (zone, now, target, wallClock, weekday, offset, relativeDay) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const ms = Date.parse(target);
    const args = { title: 'Send weekly report', remind_at_ms: ms };
    execMock.mockResolvedValue({ data: {
      id: 'r-time', list: '提醒事项', title: args.title, completed: false, remindAtMs: ms,
    } });
    const canUseTool = vi.fn<CanUseToolFn>(async (name, params) => {
      const preview = new ConfirmationGate().buildPreview(name, params);
      expect(preview?.summary).toBe('创建提醒');
      expect(preview?.diff).toContain(new Date(ms).toLocaleString('zh-CN'));
      expect(new Date(ms).getHours()).toBe(Number(wallClock.slice(11, 13)));
      return { allow: true };
    });
    const result = await run(args, makeCtx(), canUseTool);
    expect(canUseTool).toHaveBeenCalledWith('reminders_create', args);
    expect(execMock).toHaveBeenCalledWith('create_reminder', args);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const receipt = `提醒时间：${wallClock.replace(' ', ` ${weekday} `)} (${offset})（${relativeDay}，${zone}）`;
    expect(result.output).toContain(receipt);
    expect(result.meta?.remindAtMs).toBe(ms);
    expect(result.meta?.previewItem).toMatchObject({ content: { text: expect.stringContaining(receipt) } });
    expect(result.output).toMatch(/提醒时间：\d{4}-\d{2}-\d{2} 周[一二三四五六日] \d{2}:\d{2} \(UTC[+-]\d+(?::\d{2})?\)（(?:今天|明天|后天)，[^）]+）/);
  });

  it('receipt quotes actual read-back rather than the requested instant', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    execMock.mockResolvedValue({ data: {
      id: 'r-real', list: '提醒事项', title: 'Dentist', completed: false,
      remindAtMs: Date.parse('2026-11-11T14:00:00+08:00'),
    } });
    const result = await run({ title: 'Dentist', remind_at_ms: Date.parse('2026-11-10T22:00:00+08:00') });
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('提醒时间：2026-11-11 周三 14:00 (UTC+8)（Asia/Shanghai）') });
    expect(result).toMatchObject({ meta: { remindAtMs: Date.parse('2026-11-11T14:00:00+08:00') } });
  });

  it('does not invent a requested time when read-back is null or unavailable', async () => {
    for (const [remindAtMs, text] of [[null, '未设置'], [undefined, '无法确认，请在提醒事项中查看']] as const) {
      execMock.mockResolvedValue({ data: { id: 'r-none', list: '提醒事项', title: 'x', completed: false, remindAtMs } });
      expect(await run({ title: 'x', remind_at_ms: 1_800_000_000_000 })).toMatchObject({
        ok: true, output: expect.stringContaining(`提醒时间：${text}`), meta: { remindAtMs: null },
      });
    }
  });

  it('schema tells the model to quote the authoritative receipt time and use the env local date', () => {
    expect(remindersCreateModule.schema.description).toContain('quote that receipt time verbatim');
    expect(remindersCreateModule.schema.description).toContain("Today's date and Local timezone in <env>");
  });
});

describe('remind_at_local through public execute', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it.each([
    ['Asia/Shanghai', '2026-11-08T23:30:00+08:00', 'tomorrow 9am', '2026-11-09 09:00', '2026-11-09T01:00:00Z', '周一', 'UTC+8', '明天'],
    ['Asia/Shanghai', '2026-11-09T00:30:00+08:00', 'day after tomorrow 2 pm', '2026-11-11 14:00', '2026-11-11T06:00:00Z', '周三', 'UTC+8', '后天'],
    ['America/Los_Angeles', '2026-03-07T23:30:00-08:00', 'tomorrow 9am over spring DST', '2026-03-08 09:00', '2026-03-08T16:00:00Z', '周日', 'UTC-7', '明天'],
    ['America/Los_Angeles', '2026-10-31T23:30:00-07:00', 'day after tomorrow 2 pm over autumn DST', '2026-11-02 14:00', '2026-11-02T22:00:00Z', '周一', 'UTC-8', '后天'],
    ['Asia/Shanghai', '2026-11-09T00:30:00+08:00', 'evening 8:30', '2026-11-09 20:30', '2026-11-09T12:30:00Z', '周一', 'UTC+8', '今天'],
  ])('%s fixed now %s: %s → %s', async (zone, now, _request, local, instant, weekday, offset, relativeDay) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const args = { title: 'Time contract', remind_at_local: local };
    const ms = Date.parse(instant);
    execMock.mockResolvedValue({ data: { id: 'r-local', list: '提醒事项', title: args.title, completed: false, remindAtMs: ms } });
    const permission = vi.fn<CanUseToolFn>(async (tool, normalized) => {
      expect(normalized).toEqual({ title: args.title, remind_at_ms: ms });
      expect(new ConfirmationGate().buildPreview(tool, normalized)?.diff).toContain(new Date(ms).toLocaleString('zh-CN'));
      return { allow: true };
    });
    const result = await run(args, makeCtx(), permission);
    expect(permission).toHaveBeenCalledOnce();
    expect(execMock).toHaveBeenCalledWith('create_reminder', { title: args.title, remind_at_ms: ms });
    expect(args).toEqual({ title: 'Time contract', remind_at_local: local });
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining(`提醒时间：${local.replace(' ', ` ${weekday} `)} (${offset})（${relativeDay}，${zone}）`), meta: { remindAtMs: ms } });
  });

  it.each([
    '', 'tomorrow 09:00', '2026-02-30 09:00', '2026-11-09 24:00', '2026-11-09 09:60',
    '2026-11-09T09:00', '2026-11-09 09:00Z', '2026-11-09 09:00+08:00', '2026-11-09 09:00:00',
    '2026-11-09 9:00', ' 2026-11-09 09:00', null, 1794330000,
  ])('rejects invalid local input %j before any approval or write', async (local) => {
    const permission = vi.fn(allowAll);
    expect(await run({ title: 'Invalid', remind_at_local: local }, makeCtx(), permission)).toMatchObject({ ok: false, code: 'INVALID_ARGS', error: expect.stringContaining('YYYY-MM-DD HH:mm') });
    expect(permission).not.toHaveBeenCalled();
    expect(execMock).not.toHaveBeenCalled();
  });

  it('rejects a DST gap rather than silently moving it to 03:30', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    expect(await run({ title: 'Gap', remind_at_local: '2026-03-08 02:30' })).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    expect(execMock).not.toHaveBeenCalled();
  });

  it('rejects conflicting time fields and never falls back to epoch for invalid local input', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    for (const local of ['bad', '2026-11-09 09:00']) {
      expect(await run({ title: 'Conflict', remind_at_local: local, remind_at_ms: Date.parse('2026-11-09T01:00:00Z') })).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    }
    expect(execMock).not.toHaveBeenCalled();
  });

  it('keeps valid leap dates and local midnight at 00:00', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    const ms = Date.parse('2028-02-28T16:00:00Z');
    execMock.mockResolvedValue({ data: { id: 'leap', list: '提醒事项', title: 'Leap', completed: false, remindAtMs: ms } });
    expect(await run({ title: 'Leap', remind_at_local: '2028-02-29 00:00' })).toMatchObject({ ok: true, output: expect.stringContaining('2028-02-29 周二 00:00') });
    expect(execMock).toHaveBeenCalledWith('create_reminder', { title: 'Leap', remind_at_ms: ms });
  });
});

describe('past reminder time guard through public execute', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  const NOW = '2026-11-14T23:17:00-08:00';
  const pin = () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  };

  it('rejects a past remind_at_local before permission or connector, with actionable text', async () => {
    pin();
    const permit = vi.fn<CanUseToolFn>(async () => ({ allow: true }));
    const result = await run({ title: 'groceries', remind_at_local: '2026-11-14 20:30' }, makeCtx(), permit);
    expect(result).toMatchObject({ ok: false, code: 'REMINDER_TIME_IN_PAST' });
    if (result.ok) throw new Error('expected rejection');
    expect(result.error).toContain('2026-11-14 20:30');
    expect(result.error).toContain('2026-11-14 23:17');
    expect(result.error).toContain('America/Los_Angeles');
    expect(result.error).toContain('Do not create this reminder');
    expect(result.error).toContain('2026-11-15 20:30');
    expect(permit).not.toHaveBeenCalled();
    expect(execMock).not.toHaveBeenCalled();
  });

  it('rejects a past remind_at_ms passed directly', async () => {
    pin();
    const permit = vi.fn<CanUseToolFn>(async () => ({ allow: true }));
    const result = await run({ title: 'x', remind_at_ms: Date.parse(NOW) - 3 * 3600_000 }, makeCtx(), permit);
    expect(result).toMatchObject({ ok: false, code: 'REMINDER_TIME_IN_PAST' });
    expect(permit).not.toHaveBeenCalled();
  });

  it('grace boundary: 30s in the past is accepted, 120s rejected', async () => {
    pin();
    const now = Date.parse(NOW);
    execMock.mockResolvedValue({ data: { id: 'g', list: 'Work', title: 'x', completed: false, remindAtMs: now - 30_000 } });
    expect(await run({ title: 'x', remind_at_ms: now - 30_000 })).toMatchObject({ ok: true });
    expect(await run({ title: 'x', remind_at_ms: now - 120_000 })).toMatchObject({ ok: false, code: 'REMINDER_TIME_IN_PAST' });
  });

  it('future local time is unchanged', async () => {
    pin();
    const ms = Date.parse('2026-11-15T20:30:00-08:00');
    execMock.mockResolvedValue({ data: { id: 'f', list: 'Work', title: 'x', completed: false, remindAtMs: ms } });
    expect(await run({ title: 'x', remind_at_local: '2026-11-15 20:30' })).toMatchObject({ ok: true });
    expect(execMock).toHaveBeenCalledWith('create_reminder', { title: 'x', remind_at_ms: ms });
  });
});

const NOTES_POLICY = 'Omit notes unless the user explicitly asks for a note; never restate or paraphrase the title or the time in notes.';

describe('unrequested reminder notes', () => {
  it('states the notes policy in the tool description and the notes field', () => {
    expect(remindersCreateModule.schema.description).toContain(NOTES_POLICY);
    const notes = remindersCreateModule.schema.inputSchema.properties?.notes;
    expect(notes && typeof notes === 'object' && 'description' in notes && notes.description).toBe(NOTES_POLICY);
  });

  it.each([
    [{ title: '给牙医打电话', notes: '提醒：给牙医打电话' }, 'restates-title'],
    [{ title: '买菜', notes: '提醒：买菜' }, 'restates-title'],
    [{ title: '发周报', notes: '发周报' }, 'restates-title'],
    [{ title: 'Buy milk', notes: 'buy   milk!' }, 'restates-title'],
    [{ title: '买菜', notes: '  \n  ' }, 'empty'],
  ])('canUseTool receives no notes for %j (%s)', async (input, reason) => {
    execMock.mockResolvedValue({
      data: { id: 'r-notes', list: '提醒事项', title: input.title, completed: false },
    });
    const canUseTool = vi.fn<CanUseToolFn>(async () => ({ allow: true }));
    const ctx = makeCtx();
    const result = await run({ ...input }, ctx, canUseTool);
    expect(canUseTool).toHaveBeenCalledWith('reminders_create', { title: input.title });
    expect(ctx.logger.debug).toHaveBeenCalledWith('reminders_create dropped notes', { reason });
    expect(execMock).toHaveBeenCalledWith('create_reminder', { title: input.title });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.meta?.notes).toBe('');
    expect(result.meta?.previewItem).toMatchObject({
      content: { text: expect.not.stringContaining('备注') },
    });
  });

  it('keeps a note the user wrote and shows it on the receipt', async () => {
    execMock.mockResolvedValue({
      data: { id: 'r-real-note', list: '提醒事项', title: '发周报', completed: false },
    });
    const canUseTool = vi.fn<CanUseToolFn>(async () => ({ allow: true }));
    const ctx = makeCtx();
    const args = { title: '发周报', notes: '带上Q3数据' };
    const result = await run(args, ctx, canUseTool);
    expect(canUseTool).toHaveBeenCalledWith('reminders_create', args);
    expect(ctx.logger.debug).not.toHaveBeenCalledWith('reminders_create dropped notes', expect.anything());
    expect(execMock).toHaveBeenCalledWith('create_reminder', args);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.meta?.notes).toBe('带上Q3数据');
    expect(result.meta?.previewItem).toMatchObject({
      content: { text: expect.stringContaining('备注：带上Q3数据') },
    });
  });
});
