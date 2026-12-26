import { expect, it, vi } from 'vitest';
import { createRunHandle, createRunContext } from '../../../src/host/runtime/runContext';
import { finalizeOrParkDurableRun, type DurableRunTerminalInput } from '../../../src/host/agent/orchestrator/durableRunTerminal';

it('a resumable cron run fails at its time limit and parks only for a plain stop', async () => {
  const registry = {
    getDurableCheckpointState: () => ({
      schemaVersion: 1, kind: 'native', sourceMessageId: 'message', provider: 'provider', model: 'model',
      logicalOperationId: 'turn', operationId: 'operation', checkpointSequence: 1,
      workspace: { root: '/test', cwd: '/test', fingerprint: 'test' },
    }),
    terminalDurable: vi.fn(async () => undefined),
    parkDurable: vi.fn(),
    unregister: vi.fn(),
  };
  const handle = createRunHandle(createRunContext({ runId: 'cron-run', sessionId: 'cron-session', cwd: '/test', workspace: '/test' }));
  const loop = { acceptedCancelReason: 'time-limit' as 'time-limit' | undefined, cancel: vi.fn() };
  await handle.attach(loop);
  const input = {
    registry: registry as unknown as DurableRunTerminalInput['registry'],
    runId: 'cron-run', handle, completed: true, cancelled: true,
  };
  await finalizeOrParkDurableRun(input);
  expect(registry.parkDurable).not.toHaveBeenCalled();
  expect(registry.terminalDurable).toHaveBeenCalledWith(input.runId, expect.objectContaining({ status: 'failed' }), input.handle);

  loop.acceptedCancelReason = undefined;
  await finalizeOrParkDurableRun(input);
  expect(registry.parkDurable).toHaveBeenCalledWith(input.runId, { reason: 'user_stop' }, input.handle);
  expect(registry.terminalDurable).toHaveBeenCalledTimes(1);
});
