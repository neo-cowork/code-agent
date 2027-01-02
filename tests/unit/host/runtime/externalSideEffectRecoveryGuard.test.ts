import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isToolExecutionOutcomeUnknown } from '../../../../src/shared/constants/timeouts';
import { NativeRecoveryHost, type NativeRecoveryDescriptor, type NativeRecoveryHostPorts } from '../../../../src/host/runtime/nativeRecoveryHost';
import type { RunRehydrationPlan } from '../../../../src/host/runtime/durableRunStores';
import type { PendingOperation } from '../../../../src/shared/contract/durableRun';
import type { RunRegistry } from '../../../../src/host/runtime/runRegistry';

const checkpointMocks = vi.hoisted(() => ({
  registry: {
    hasDurableOwner: vi.fn(() => true),
    get: vi.fn((): object | undefined => ({})),
    checkpointNativeToolOperation: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../../../src/host/app/applicationRunRegistry', () => ({
  getConfiguredApplicationRunRegistry: () => checkpointMocks.registry,
}));

import { prepareNativeToolCheckpoint } from '../../../../src/host/tools/nativeToolCheckpoint';

function makePlan(operation: PendingOperation): RunRehydrationPlan {
  return {
    envelope: {
      schemaVersion: 1,
      runId: 'run-ext-1',
      sessionId: 'session-ext-1',
      engine: { kind: 'native' },
      status: 'recovering',
      attempt: 2,
      cursor: { nextEventSeq: 2, checkpointSeq: 1 },
      owner: { ownerId: 'owner', processInstanceId: 'new', epoch: 2, leaseExpiresAt: 100 },
      pendingOperations: [operation],
      childRuns: [],
      createdAt: 1,
      updatedAt: 2,
    },
    previousAttempt: {
      runId: 'run-ext-1',
      attempt: 1,
      processInstanceId: 'old',
      ownerId: 'owner',
      ownerEpoch: 1,
      status: 'lost',
      startedAt: 1,
    },
    checkpoint: {
      runId: 'run-ext-1',
      checkpointSeq: 1,
      attempt: 1,
      eventSeq: 1,
      status: 'running',
      cursor: { nextEventSeq: 2, checkpointSeq: 1 },
      state: {
        schemaVersion: 1,
        kind: 'native',
        sourceMessageId: 'msg-1',
        provider: 'provider',
        model: 'model',
        workspace: { root: '/repo', cwd: '/repo', fingerprint: 'fp' },
        logicalOperationId: 'logical-1',
        operationId: operation.operationId,
        phase: 'tool_dispatched',
        checkpointSequence: 1,
      },
      checksum: 'x',
      createdAt: 1,
    },
    pendingOperations: [operation],
    childRuns: [],
    requiresHumanConfirmation: operation.requiresHumanConfirmation ? [operation] : [],
  };
}

function makeToolOperation(overrides: Partial<PendingOperation> = {}): PendingOperation {
  return {
    runId: 'run-ext-1',
    operationId: 'tool:call-1',
    attempt: 1,
    kind: 'tool_call',
    status: 'dispatched',
    idempotencyKey: 'stable',
    sideEffect: true,
    preparedAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeRecoveryFixture(overrides: Partial<NativeRecoveryHostPorts> = {}) {
  const registry = { checkpointDurable: vi.fn(), terminalDurable: vi.fn() } as unknown as RunRegistry;
  const ports: NativeRecoveryHostPorts = {
    resolveWorkspace: vi.fn(async (_descriptor: NativeRecoveryDescriptor) => ({
      ok: true as const,
      root: '/repo',
      cwd: '/repo',
      fingerprint: 'fp',
    })),
    model: {
      dispatchPrepared: vi.fn(async () => ({ resultRef: 'model:prepared' })),
      queryResult: vi.fn(async () => null),
      canRetrySafely: vi.fn(async () => false),
      retrySafe: vi.fn(async () => ({ resultRef: 'model:retried' })),
    },
    tool: {
      queryResult: vi.fn(async () => null),
      classifyReplaySafety: vi.fn(async () => ({ stored: 'unknown' as const, current: 'unknown' as const })),
      dispatchPrepared: vi.fn(async () => ({ resultRef: 'tool:replayed' })),
      interrupt: vi.fn(async () => ({ resultRef: 'tool:interrupted' })),
    },
    approval: { read: vi.fn(async () => 'pending' as const) },
    ...overrides,
  };
  return { registry, ports, handler: new NativeRecoveryHost(registry, ports).createHandler() };
}

describe('N-IDEMP-RECOVERY-GUARD: timeout names, external checkpoint dedup flag, and guard_halt recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkpointMocks.registry.get.mockReturnValue({});
  });

  it('recognizes canonical registered write/process tool names in isToolExecutionOutcomeUnknown', () => {
    for (const name of ['Write', 'Append', 'Edit', 'Process', 'write_file', 'edit_file', 'mail_send']) {
      expect(isToolExecutionOutcomeUnknown(name)).toBe(true);
    }
    for (const safeName of ['Read', 'Glob', 'Grep', 'list_directory']) {
      expect(isToolExecutionOutcomeUnknown(safeName)).toBe(false);
    }
  });

  it('marks external side-effect tools as canDeduplicate=false while keeping local writes deduplicatable', async () => {
    await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sourceMessageId: 'msg-1',
      toolName: 'mail_send',
      toolDefinition: {
        name: 'mail_send',
        description: 'Send email',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: true,
        permissionLevel: 'network',
      },
      toolCallId: 'call-mail',
      executionId: 'exec-mail',
      startedAt: 100,
    });

    expect(checkpointMocks.registry.checkpointNativeToolOperation).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'mail_send',
      sideEffect: true,
      canDeduplicate: false,
    }));

    await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sourceMessageId: 'msg-1',
      toolName: 'Write',
      toolDefinition: {
        name: 'Write',
        description: 'Write local file',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: true,
        permissionLevel: 'write',
      },
      toolCallId: 'call-write',
      executionId: 'exec-write',
      startedAt: 101,
    });

    expect(checkpointMocks.registry.checkpointNativeToolOperation).toHaveBeenLastCalledWith(expect.objectContaining({
      toolName: 'Write',
      sideEffect: true,
      canDeduplicate: true,
    }));
  });

  it('parks native external side-effect tools with guard_halt when requiresHumanConfirmation is set', async () => {
    const { handler, ports, registry } = makeRecoveryFixture();
    const pending = makeToolOperation({
      providerOperationId: 'exec-mail-1',
      requiresHumanConfirmation: true,
    });

    await expect(handler.recover(makePlan(pending), 10)).resolves.toMatchObject({
      status: 'requires_review',
      reason: 'unknown_write_side_effect',
    });
    expect(ports.tool.dispatchPrepared).not.toHaveBeenCalled();
    expect(ports.tool.interrupt).not.toHaveBeenCalled();
    expect(registry.checkpointDurable).toHaveBeenCalledWith('run-ext-1', expect.objectContaining({
      status: 'waiting',
      interruptCause: 'guard_halt',
    }));
  });

  it('does not guard_halt an unstarted prepared operation (e.g. env_blocked before dispatch)', async () => {
    const { handler, ports, registry } = makeRecoveryFixture();
    const pending = makeToolOperation({
      status: 'prepared',
      providerOperationId: undefined,
      requiresHumanConfirmation: true,
    });

    await expect(handler.recover(makePlan(pending), 10)).resolves.toMatchObject({
      status: 'recovered',
      reason: 'interrupt_unproven_tool_replay',
    });
    expect(ports.tool.dispatchPrepared).not.toHaveBeenCalled();
    expect(ports.tool.interrupt).toHaveBeenCalledOnce();
    expect(registry.checkpointDurable).toHaveBeenCalledWith('run-ext-1', expect.objectContaining({
      status: 'running',
    }));
  });
});
