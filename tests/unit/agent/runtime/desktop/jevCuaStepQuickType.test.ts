import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { CuaStateAdapter, type CuaDriverPort } from '../../../../../src/host/mcp/cuaStateAdapter';
import { CuaStatefulComputerUseHandler } from '../../../../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse';
import { RunRegistry } from '../../../../../src/host/runtime/runRegistry';
import { SurfaceExecutionRuntime } from '../../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { resolveCuaJevStep } from '../../../../../src/host/agent/runtime/desktop/jevCuaStep';
import { quickTask, type QuickModelResult } from '../../../../../src/host/model/quickModel';
import { answers, button, context, FakeHost, snapshot, stubSystemOne } from '../browser/jevBrowserTestKit';
import type { JevSystemOneCall } from '../../../../../src/shared/constants/jevQuestions';

vi.mock('../../../../../src/host/model/quickModel', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/model/quickModel')>(),
  quickTask: vi.fn(),
}));

async function runSetValue(sessionId: string, generated: QuickModelResult) {
  const runId = `run-${sessionId}`;
  const workspace = process.cwd();
  const registry = new RunRegistry();
  registry.start({ runId, sessionId, workspace });
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const writes: Array<{ operation: string; args: Record<string, unknown> }> = [];
  let snapshot = 0;
  const driver: CuaDriverPort = {
    getGeneration: () => 'cua-driver:quick-type',
    async call(operation, args) {
      if (operation === 'list_windows') {
        return {
          success: true,
          structured: { windows: [{
            pid: 42, window_id: 7, app_name: 'TextEdit', title: 'notes.txt',
            is_on_screen: true, on_current_space: true,
          }] },
        };
      }
      if (operation === 'get_window_state') {
        return {
          success: true,
          structured: {
            snapshot_id: `snap-${++snapshot}`,
            screenshot_width: 200,
            screenshot_height: 100,
            elements: [{
              element_index: 1, element_token: 'token-1', role: 'AXTextArea',
              label: 'Notes', frame: { x: 10, y: 10, w: 80, h: 20 }, depth: 2,
            }],
          },
          screenshot: { data: Buffer.from('shot').toString('base64'), mimeType: 'image/png' },
        };
      }
      if (operation !== 'start_session' && operation !== 'end_session') {
        writes.push({ operation, args });
      }
      return { success: true, output: 'ok' };
    },
  };
  let judgement = 0;
  const systemOne: JevSystemOneCall = async () => {
    const first = judgement++ === 0;
    return {
      mutation: { choice: first ? 'set_value' : 'stop', confidence: 0.9 },
      target: { choice: first ? 'e1' : 'no_target', confidence: 0.9 },
      done: { noul: first ? 0.1 : 0.95 },
      risk: { noul: 0.1 },
    };
  };
  const handler = new CuaStatefulComputerUseHandler(new CuaStateAdapter(driver), runtime,
    (dispatch) => resolveCuaJevStep(dispatch, { systemOne, recordCost() {} }));
  const warnings: Array<{ message: string; meta?: unknown }> = [];
  const abortSignal = new AbortController().signal;
  const context: ToolContext = {
    runId, sessionId, workspace, workingDir: workspace, abortSignal,
    turnId: `turn-${sessionId}`, agentId: 'agent-a', currentToolCallId: `tool-${sessionId}`,
    logger: {
      debug() {},
      info() {},
      warn(message, meta) { warnings.push({ message, meta }); },
      error() {},
    },
    emit() {},
  };

  vi.mocked(quickTask).mockResolvedValueOnce(generated);
  const result = await handler.execute(
    { operation: 'execute_goal', task: 'set the TextEdit note to the new value' },
    context,
    async () => ({ allow: true }),
  );
  expect(quickTask).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('Field: Document text'), 64, abortSignal, { literalText: true },
  );
  return { result, warnings, writes };
}

describe('desktop Jev step production quick type', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_CUA_JEV_STEP', '1');
    vi.mocked(quickTask).mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    {
      name: 'failed call',
      reason: 'type_value_request_failed',
      generated: { success: false, failureReason: 'empty_response' } satisfies QuickModelResult,
      warning: { message: 'cua jev step quick type failed', meta: { failureReason: 'empty_response' } },
    },
    {
      name: 'truncated response',
      reason: 'type_value_truncated',
      generated: { success: false, failureReason: 'truncated_response' } satisfies QuickModelResult,
      warning: { message: 'cua jev step quick type returned truncated content', meta: { failureReason: 'truncated_response' } },
    },
    {
      name: 'blank content',
      reason: 'type_value_empty',
      generated: { success: true, content: ' \n ' } satisfies QuickModelResult,
      warning: { message: 'cua jev step quick type returned blank content' },
    },
  ])('logs the cause and hands back on $name', async ({ name, generated, reason, warning }) => {
    const { result, warnings, writes } = await runSetValue(name, generated);
    expect(result.meta?.cuaJevStepV1).toMatchObject({
      status: 'fallback', reason, steps: 0,
    });
    expect(JSON.parse(result.ok ? result.output : result.error)).toMatchObject({
      result: { status: 'fallback', reason, steps: 0 },
    });
    expect(writes).toEqual([]);
    expect(warnings).toEqual([warning]);
  });

  it('delivers the generated value without warning', async () => {
    const { result, warnings, writes } = await runSetValue('success', {
      success: true,
      content: ' New note\n ',
    });
    expect(result.ok).toBe(true);
    expect(writes).toEqual([{
      operation: 'set_value',
      args: expect.objectContaining({ value: 'New note', delivery_mode: 'background' }),
    }]);
    expect(warnings).toEqual([]);
  });
});

describe('browser and desktop Jev step quick type parity', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_CUA_JEV_STEP', '1');
    vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
    vi.mocked(quickTask).mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  async function browserType(generated: QuickModelResult) {
    const host = new FakeHost([snapshot('Form', [{ ...button('tref_email', 'Email'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => answers({ operation: 'type', target: 'tref_email' }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');
    vi.mocked(quickTask).mockReset();
    vi.mocked(quickTask).mockResolvedValueOnce(generated);
    const result = await driver.run({ task: 'Fill the email field' }, { ...context(), logger: { warn } });
    return { reason: result.metadata?.reason, types: host.types, warning: warn.mock.calls[0] };
  }

  it.each([
    {
      name: 'failed call',
      generated: { success: false, failureReason: 'empty_response' } satisfies QuickModelResult,
    },
    {
      name: 'truncated response',
      generated: { success: false, failureReason: 'truncated_response' } satisfies QuickModelResult,
    },
    {
      name: 'blank content',
      generated: { success: true, content: ' \n ' } satisfies QuickModelResult,
    },
  ])('hands back the same reason and log on $name', async ({ name, generated }) => {
    const desktop = await runSetValue(`parity-${name}`, generated);
    const browser = await browserType(generated);
    expect(browser.types).toEqual([]);
    expect(desktop.writes).toEqual([]);
    expect(desktop.result.meta?.cuaJevStepV1).toMatchObject({
      status: 'fallback', reason: browser.reason, steps: 0,
    });
    const [message, meta] = browser.warning;
    expect(desktop.warnings).toEqual([{ message: message.replace(/^browser /, 'cua '), meta }]);
  });
});
