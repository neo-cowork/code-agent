// The pre-approval reminder lookup while the macOS permission dialog is unanswered.
// Real ToolExecutor, resolver, tool modules and Reminders connector; only the process, passive shell and ledger are stubbed.
// Evidence class: hermetic-protocol.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS, ENV_ASSIST_BRIDGE_TIMEOUT_MS } from '../../../src/shared/constants/envAssist';

const seam = vi.hoisted(() => ({
  language: 'en' as 'zh' | 'en',
  probe: vi.fn<(target: string, ask: false) => Promise<number>>(),
  remindersData: vi.fn<() => Promise<number>>(),
  launch: vi.fn<(cmd: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>>(),
}));
const ledger = vi.hoisted(() => ({
  appendPermissionDecision: vi.fn(), appendToolExecutionBegin: vi.fn(), appendToolExecutionComplete: vi.fn(),
}));
vi.mock('child_process', async (original) => ({
  ...await original<typeof import('child_process')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: seam.launch }),
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (original) => ({
  ...await original<object>(),
  resolveShellBridgeClientFromEnv: () => ({}),
}));
vi.mock('../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => ({
    AEDeterminePermissionToAutomateTarget: seam.probe, EKAuthorizationStatusForReminders: seam.remindersData,
  }),
}));
vi.mock('../../../src/host/services/core/configService', async (original) => ({
  ...await original<object>(),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: seam.language } }), onSettingsUpdated: () => () => undefined }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ledger }));

import { getConnectorRegistry } from '../../../src/host/connectors';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { remindersDeleteModule } from '../../../src/host/tools/modules/connectors/remindersDelete';
import { remindersUpdateModule } from '../../../src/host/tools/modules/connectors/remindersUpdate';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const WAIT = APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS;
const TOOL_LIMIT_MS = 120_000;
/** Longer than the shared retry window: a card shown after the wait would let the tool start a second one. */
const USER_DECISION_MS = APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS * 2;
const target = { list: 'Fixture list', reminder_id: 'fixture-id' };
const cases = [
  { tool: 'reminders_update', args: { ...target, title: 'Fixture reminder' }, unchanged: 'The reminder was not changed.' },
  { tool: 'reminders_delete', args: target, unchanged: 'The reminder was not deleted.' },
] as const;

let testTime = Date.UTC(2026, 0, 1);
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

function killAtBudget() {
  seam.launch.mockImplementation((_cmd, _args, { timeout }) => new Promise((_, reject) => {
    setTimeout(() => reject(Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM', stderr: '' })), timeout);
  }));
}

/** Runs one call from the production executor entry and reports how long it took on the fake clock. */
function start(tool: string, args: Record<string, unknown>) {
  const requestPermission = vi.fn<ConstructorParameters<typeof ToolExecutor>[0]['requestPermission']>(
    () => new Promise((resolve) => {
      setTimeout(() => resolve({ approved: true, approvalSource: 'user' }), USER_DECISION_MS);
    }),
  );
  const executor = new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' });
  const startedAt = Date.now();
  let elapsedMs: number | undefined;
  const result = executor.execute(tool, { ...args }, { sessionId: 'fixture-session', currentToolCallId: `call-${tool}` })
    .finally(() => { elapsedMs = Date.now() - startedAt; });
  return { result, requestPermission, elapsed: () => elapsedMs };
}

beforeAll(() => {
  const registry = getProtocolRegistry();
  for (const module of [remindersUpdateModule, remindersDeleteModule]) {
    if (!registry.has(module.schema.name)) registry.register(module.schema, async () => module);
  }
});
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.useFakeTimers();
  // Keep the retry window from one test out of the next test's clock.
  testTime += 600_000;
  vi.setSystemTime(testTime);
  vi.resetAllMocks();
  seam.language = 'en';
  seam.probe.mockResolvedValue(-1744);
  seam.remindersData.mockResolvedValue(3);
  resetDecisionHistory();
  resetRemindersConnectorReadiness();
  const connectors = getConnectorRegistry();
  connectors.configure([]);
  connectors.register(remindersConnector);
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', platform);
});
afterAll(() => { getConnectorRegistry().configure([]); });

describe('③ the approval step stops after one permission wait', () => {
  for (const { tool, args, unchanged } of cases) {
    it.each(['en', 'zh'] as const)(`${tool} ends without a card or a second script (%s)`, async (language) => {
      seam.language = language;
      killAtBudget();
      const call = start(tool, args);
      await vi.advanceTimersByTimeAsync(TOOL_LIMIT_MS - 1);
      expect({ launches: seam.launch.mock.calls.length, cards: call.requestPermission.mock.calls.length, elapsedMs: call.elapsed() })
        .toEqual({ launches: 1, cards: 0, elapsedMs: WAIT });
      const result = await call.result;
      expect(result).toMatchObject({ success: false, metadata: { code: 'awaiting_permission' } });
      expect(result.error).toContain(unchanged);
      expect(result.error).toContain('Do not work around this by running osascript');
      expect(result.error).toContain(language === 'en' ? 'Waiting for you to allow Reminders' : '正在等待你允许访问Reminders');
      expect(result.error).not.toMatch(/timeout|did not respond|超时|list_reminders/i);

      // Past the shared window, a new request waits for the answer again.
      await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
      const again = start(tool, args);
      await vi.advanceTimersByTimeAsync(WAIT);
      await expect(again.result).resolves.toMatchObject({ metadata: { code: 'awaiting_permission' } });
      expect(again.requestPermission).not.toHaveBeenCalled();
      expect(seam.launch).toHaveBeenCalledTimes(2);
    });
  }

  // Real macOS: an open dialog also holds the silent check, so the second reading never answers.
  it.each(cases)('$tool ends the same way when the dialog holds the silent check', async ({ tool, args, unchanged }) => {
    killAtBudget();
    seam.probe.mockImplementation(() => seam.launch.mock.calls.length === 0 ? Promise.resolve(-1744) : new Promise((_, reject) => {
      setTimeout(() => reject(new Error('env_assist_bridge:bridge_unreachable')), ENV_ASSIST_BRIDGE_TIMEOUT_MS);
    }));
    const call = start(tool, args);
    await vi.advanceTimersByTimeAsync(TOOL_LIMIT_MS - 1);
    expect({ launches: seam.launch.mock.calls.length, cards: call.requestPermission.mock.calls.length, ended: call.elapsed() !== undefined })
      .toEqual({ launches: 1, cards: 0, ended: true });
    await expect(call.result).resolves.toMatchObject({
      success: false, error: expect.stringContaining(unchanged), metadata: { code: 'awaiting_permission' },
    });
  });

  it.each(cases)('$tool ends the same way when only the dialog for the reminders themselves is open', async ({ tool, args, unchanged }) => {
    killAtBudget();
    seam.probe.mockResolvedValue(0);
    seam.remindersData.mockResolvedValue(0);
    const call = start(tool, args);
    await vi.advanceTimersByTimeAsync(TOOL_LIMIT_MS - 1);
    expect({ budgets: seam.launch.mock.calls.map((launch) => launch[2].timeout), cards: call.requestPermission.mock.calls.length, elapsedMs: call.elapsed() })
      .toEqual({ budgets: [WAIT], cards: 0, elapsedMs: WAIT });
    await expect(call.result).resolves.toMatchObject({
      success: false, error: expect.stringContaining(unchanged), metadata: { code: 'awaiting_permission' },
    });
  });

  it('gives the same failure the tool module gives', async () => {
    killAtBudget();
    for (const { tool, args } of cases) {
      const call = start(tool, args);
      await vi.advanceTimersByTimeAsync(WAIT);
      const early = await call.result;
      const module = tool === 'reminders_update' ? remindersUpdateModule : remindersDeleteModule;
      // Still inside the retry window, so the module reports the same unanswered dialog without a script.
      const direct = await (await module.createHandler()).execute({ ...args }, {
        sessionId: 'fixture-session', workingDir: '/tmp/workbench', abortSignal: new AbortController().signal,
        logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }, emit: () => undefined,
      }, async () => ({ allow: true }));
      if (direct.ok) throw new Error('The module must not succeed while the dialog is unanswered');
      expect({ error: early.error, userMessage: early.userMessage, code: early.metadata?.code })
        .toEqual({ error: direct.error, userMessage: direct.userMessage, code: direct.code });
      await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
    }
  });
});

describe('other lookup failures in the approval step are unchanged', () => {
  const failures = [
    // An answer given at the last second: the second passive reading is no longer undecided.
    { name: 'ordinary timeout', probe: 0, fail: () => killAtBudget() },
    { name: 'denied', probe: -1743, fail: () => seam.launch.mockRejectedValue(Object.assign(
      new Error('Command failed: osascript'), { stderr: 'Not authorized to send Apple events to Reminders. (-1743)' })) },
  ];
  it.each(failures)('$name: delete asks to list again, update still shows its card', async ({ probe, fail }) => {
    seam.probe.mockResolvedValue(probe);
    fail();
    const remove = start('reminders_delete', target);
    await vi.advanceTimersByTimeAsync(TOOL_LIMIT_MS);
    const removed = await remove.result;
    expect(removed).toMatchObject({
      success: false,
      error: 'Could not look up the reminder before delete, so nothing was changed. Call reminders list_reminders and try again.',
    });
    expect(removed.metadata?.code).toBeUndefined();
    expect(remove.requestPermission).not.toHaveBeenCalled();

    const update = start('reminders_update', cases[0].args);
    await vi.advanceTimersByTimeAsync(TOOL_LIMIT_MS);
    await update.result;
    expect(update.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('not found: neither tool shows a card', async () => {
    seam.probe.mockResolvedValue(0);
    seam.launch.mockRejectedValue(Object.assign(new Error('Command failed: osascript'), { stderr: "Can't get reminder id. (-1728)" }));
    for (const { tool, args } of cases) {
      const call = start(tool, args);
      await vi.advanceTimersByTimeAsync(0);
      const result = await call.result;
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('No reminder matches') });
      expect(result.metadata?.code).toBeUndefined();
      expect(call.requestPermission).not.toHaveBeenCalled();
    }
  });
});
