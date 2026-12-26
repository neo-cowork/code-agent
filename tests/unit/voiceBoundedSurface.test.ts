import { expect, it, vi } from 'vitest';
import { getApplicationRunRegistry } from '../../src/host/app/applicationRunRegistry';
import { getSurfaceExecutionRuntime } from '../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import { getProtocolRegistry } from '../../src/host/tools/protocolRegistry';
import { browserActionSchema } from '../../src/host/plugins/builtin/browserControl/browserAction.schema';
import { runBoundedBackgroundTool } from '../../src/host/task/boundedBackgroundTool';

const browser = vi.hoisted(() => ({
  logger: { log: vi.fn(), getLogsAsString: () => '' },
  beginTrace: vi.fn(() => ({})),
  finishTrace: vi.fn(() => ({})),
  ensureSession: vi.fn(async () => undefined),
  getSessionState: () => ({ sessionId: 'browser', profileId: 'profile' }),
  isRunning: () => false,
}));
vi.mock('../../src/host/services/infra/browserPool', async (original) => ({
  ...await original<typeof import('../../src/host/services/infra/browserPool')>(),
  getBrowserService: () => browser,
}));

it('binds approved voice navigation through the real resolver to an auxiliary Surface owner', async () => {
  const registry = getApplicationRunRegistry();
  const runtime = getSurfaceExecutionRuntime();
  const sessionId = 'voice-surface-session';
  const taskId = 'voice-surface-work';
  const foreground = registry.start({ sessionId, cwd: process.cwd() });
  const protocol = getProtocolRegistry();
  protocol.register(browserActionSchema, async () =>
    (await import('../../src/host/plugins/builtin/browserControl/browserAction')).browserActionModule);
  const prepare = runtime.prepareBrowserSession.bind(runtime);
  const prepared = vi.fn();
  const probe = vi.spyOn(runtime, 'prepareBrowserSession').mockImplementation(input => {
    const { session } = prepare(input);
    prepared(session.conversationId, session.runId, registry.getBySessionId(sessionId)?.context.runId);
    throw new Error('stop after ownership check');
  });
  const approve = vi.fn(async () => ({ approved: true, approvalSource: 'user' }));
  try {
    const result = await runBoundedBackgroundTool({
      backgroundRuns: new Map(),
      createOrchestrator: () => ({
        getWorkingDirectory: () => process.cwd(),
        requestInteractiveToolPermission: approve,
      } as never),
      emitAgentEvent: async () => undefined,
      emitEvent: vi.fn(),
      release: vi.fn(),
    }, {
      taskId, sessionId, toolName: 'browser_action',
      params: { action: 'navigate', url: 'https://docs.example.com/pricing', engine: 'managed' },
      validateToolCall: () => ({ ok: true }),
    });
    expect(probe, result.error).toHaveBeenCalledOnce();
    expect(probe.mock.results[0].value).toEqual(new Error('stop after ownership check'));
    expect(prepared, result.error).toHaveBeenCalledWith(sessionId, taskId, foreground.context.runId);
    expect(registry.get(taskId)).toBeUndefined();
    expect(registry.getBySessionId(sessionId)).toBe(foreground);
  } finally {
    probe.mockRestore();
    protocol.unregister(browserActionSchema.name);
    registry.unregister(foreground.context.runId, foreground);
  }
});
