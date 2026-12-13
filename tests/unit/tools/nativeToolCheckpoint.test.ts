import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  registry: {
    hasDurableOwner: vi.fn(() => true),
    // 重启后 recoverDurable 只登记 durable owner、不注册 RunHandle：get 返回 undefined 即那种状态。
    get: vi.fn((): object | undefined => ({})),
    checkpointNativeToolOperation: vi.fn().mockResolvedValue(undefined),
  },
  getMessages: vi.fn(() => {
    throw new Error('host database must not be read');
  }),
}));

vi.mock('../../../src/host/app/applicationRunRegistry', () => ({
  getConfiguredApplicationRunRegistry: () => mocks.registry,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getMessages: mocks.getMessages }),
}));

import { prepareNativeToolCheckpoint } from '../../../src/host/tools/nativeToolCheckpoint';

describe('prepareNativeToolCheckpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.registry.get.mockReturnValue({}); // 缺省：有活 handle
  });

  it('uses the runtime source message without reading the host database', async () => {
    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sessionId: 'session-1',
      sourceMessageId: 'message-1',
      toolName: 'spawn_agent',
      toolDefinition: {
        name: 'spawn_agent',
        description: 'Spawn agents',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: false,
        permissionLevel: 'read',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
    });

    await checkpoint.complete(true);

    expect(mocks.getMessages).not.toHaveBeenCalled();
    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      sourceMessageId: 'message-1',
      status: 'dispatched',
    }));
    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      sourceMessageId: 'message-1',
      status: 'succeeded',
    }));
  });

  it('forwards the live goal snapshot into both tool fences', async () => {
    const goalRecoverySnapshot = {
      contract: { goal: 'finish', verifyCommand: 'true', tokenBudget: 100, maxTurns: 2 },
      status: 'pending' as const,
      inactiveTurns: 0,
      completionRequested: false,
      swarmTokensUsed: 0,
      gateFailureCounts: { 1: 0, 2: 0 },
      verificationDegraded: false,
      turnsCompleted: 1,
      tokensUsed: 12,
      inputTokensUsed: 8,
      outputTokensUsed: 4,
      wallClockElapsedMs: 120,
    };
    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sessionId: 'session-1',
      sourceMessageId: 'message-1',
      toolName: 'Read',
      toolDefinition: {
        name: 'Read',
        description: 'Read',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: false,
        permissionLevel: 'read',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
      goalRecoverySnapshot,
    });

    await checkpoint.complete(true);

    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      isGoalRun: true,
      goalState: goalRecoverySnapshot,
    }));
    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      isGoalRun: true,
      goalState: goalRecoverySnapshot,
    }));
  });

  it('durable owner without a live handle (run recovered waiting after a restart): no-op checkpoint, nothing written', async () => {
    mocks.registry.get.mockReturnValue(undefined);

    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sessionId: 'session-1',
      sourceMessageId: 'message-1',
      toolName: 'Write',
      toolDefinition: {
        name: 'Write',
        description: 'Write',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: true,
        permissionLevel: 'write',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
    });

    await expect(checkpoint.complete(true)).resolves.toBeUndefined();
    expect(mocks.registry.get).toHaveBeenCalledWith('run-1');
    expect(mocks.registry.checkpointNativeToolOperation).not.toHaveBeenCalled();
    expect(mocks.getMessages).not.toHaveBeenCalled();
  });

  it('handle unregistered while the tool was in flight: the completion is skipped instead of rethrowing', async () => {
    mocks.registry.get.mockReturnValue({});
    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sourceMessageId: 'message-1',
      toolName: 'Read',
      toolDefinition: {
        name: 'Read',
        description: 'Read',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: false,
        permissionLevel: 'read',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
    });
    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenCalledTimes(1);

    mocks.registry.get.mockReturnValue(undefined);
    await expect(checkpoint.complete(true)).resolves.toBeUndefined();
    expect(mocks.registry.checkpointNativeToolOperation).toHaveBeenCalledTimes(1);
  });

  it('a live durable run still fails loudly when the completion write really fails', async () => {
    mocks.registry.get.mockReturnValue({});
    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sourceMessageId: 'message-1',
      toolName: 'Read',
      toolDefinition: {
        name: 'Read',
        description: 'Read',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: false,
        permissionLevel: 'read',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
    });
    mocks.registry.checkpointNativeToolOperation.mockRejectedValueOnce(new Error('database is locked'));

    await expect(checkpoint.complete(true)).rejects.toThrow('database is locked');
  });

  it('handle unregistered between the liveness check and the completion write: skipped, not rethrown', async () => {
    mocks.registry.get.mockReturnValue({});
    const checkpoint = await prepareNativeToolCheckpoint({
      runId: 'run-1',
      sourceMessageId: 'message-1',
      toolName: 'Read',
      toolDefinition: {
        name: 'Read',
        description: 'Read',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: false,
        permissionLevel: 'read',
      },
      toolCallId: 'call-1',
      executionId: 'execution-1',
      startedAt: 100,
    });
    // 收尾写入抛的正是「run 已不 active」；此刻复查 handle 也没了 → 跳过，不顶替工具结果。
    mocks.registry.checkpointNativeToolOperation.mockRejectedValueOnce(new Error('Native Durable Run run-1 is not active'));
    mocks.registry.get.mockReturnValue(undefined);

    await expect(checkpoint.complete(true)).resolves.toBeUndefined();
    expect(mocks.registry.hasDurableOwner).toHaveBeenLastCalledWith('run-1');
  });
});
