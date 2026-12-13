import express from 'express';
import http from 'http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import type { Message } from '../../../src/shared/contract';
import {
  DURABLE_RUN_SCHEMA_VERSION,
  type PendingOperation,
  type RunCheckpoint,
  type RunEngineRef,
  type RunOwnerLease,
} from '../../../src/shared/contract/durableRun';
import type { DurableCheckpointInput, PrepareOperationInput } from '../../../src/host/runtime/durableRunKernel';
import { CLIENT_INSTANCE_ID_HEADER } from '../../../src/shared/ipc/clientInstance';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import {
  inMemorySessionsProjection,
  sessionMessagesProjection,
} from '../../../src/web/helpers/webSessionStore';
import {
  __resetSSEReplayBufferForTests,
  registerSSEClient,
  sseClients,
} from '../../../src/web/helpers/sse';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { QueuedInputRepository } from '../../../src/host/services/core/repositories/QueuedInputRepository';

const mockCreateAgentLoop = vi.fn();
const mockCreateRunToolExecutor = vi.fn((..._args: unknown[]) => ({ execute: vi.fn() }));
const configServiceMocks = vi.hoisted(() => ({
  onSettingsUpdated: vi.fn(),
  getSettings: vi.fn(() => ({
    permissions: {
      autoApprove: { read: true, write: false, execute: false, network: false },
      devModeAutoApprove: false,
    },
    models: { default: 'openai', providers: {}, routing: {} },
  })),
  isDevModeAutoApproveEnabled: vi.fn(() => false),
}));

const durableStub = vi.hoisted(() => ({
  getLatestRootRunAsOf: vi.fn<() => Promise<unknown>>(async () => null),
  get: vi.fn<() => Promise<unknown>>(async () => null),
}));

const persistedMessages: Message[] = [];
const mockDb = vi.hoisted(() => ({
  getDb: vi.fn(() => ({})),
  getSession: vi.fn(() => ({
    id: 'session-cross-tab',
    title: 'Existing Finished Session',
  })),
  createSessionWithId: vi.fn(),
  updateSession: vi.fn(),
  addMessage: vi.fn((_sid: string, msg: Message) => {
    persistedMessages.push(msg);
  }),
  updateMessage: vi.fn(),
  getMessages: vi.fn(() => [...persistedMessages]),
  getMessageById: vi.fn((_sid: string, id: string) => persistedMessages.find((m) => m.id === id) ?? null),
  listRecordedWorkingDirectories: vi.fn(() => []),
  getDurableRunRepository: vi.fn(() => durableStub),
  getSessionForkLineage: vi.fn<() => unknown>(() => null),
  getSessionForkContextSource: vi.fn<() => unknown>(() => null),
  getSessionForkContextHandoff: vi.fn<() => unknown>(() => null),
  prepareSessionForkContextHandoff: vi.fn(() => ({})),
  markSessionForkContextHandoffDispatching: vi.fn(() => ({})),
  markSessionForkContextHandoffConsumed: vi.fn(() => ({})),
}));

vi.spyOn(QueuedInputRepository.prototype, 'enqueue').mockImplementation(() => undefined);

vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => ({
    getConfig: () => ({
      modelConfig: {
        provider: 'xiaomi',
        model: 'mimo-v2.5-pro',
        apiKey: 'mock-key',
      },
      systemPrompt: '',
    }),
  })),
}));

vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: (...args: unknown[]) => mockCreateAgentLoop(...args),
  createRunToolExecutor: (...args: unknown[]) => mockCreateRunToolExecutor(...args),
  getToolExecutor: vi.fn(() => undefined),
}));

vi.mock('../../../src/host/services/core/configService', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/core/configService')>(
    '../../../src/host/services/core/configService',
  );
  return {
    ...actual,
    getConfigService: () => configServiceMocks,
  };
});

vi.mock('../../../src/host/session/modelSessionState', () => ({
  getModelSessionState: () => ({
    getOverride: vi.fn(() => null),
  }),
}));

vi.mock('../../../src/host/session/modelOverridePersistence', () => ({
  rehydrateModelOverrideFromSession: vi.fn(() => null),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => mockDb,
}));

vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getWorkspaceScope: vi.fn(),
  }),
}));

vi.mock('../../../src/host/telemetry', () => ({
  getTelemetryCollector: () => ({
    endSession: vi.fn(),
  }),
}));

function fakeSSEResponse(): { res: Response; frames: string[] } {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write: (chunk: string) => {
      frames.push(chunk);
      return true;
    },
    end: () => undefined,
  } as unknown as Response;
  return { res, frames };
}

function parseAgentEvents(frames: string[]): Array<Record<string, unknown>> {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)) as { channel: string; args: Record<string, unknown> })
    .filter((entry) => entry.channel === IPC_CHANNELS.AGENT_EVENT)
    .map((entry) => entry.args);
}

describe('N-FIX-CROSS-TAB-SAME-SESSION-STALE-REPLAY: production /api/run route mirrors pre-persisted user message to peer tabs', () => {
  let server: http.Server | undefined;
  let baseUrl = '';
  const runRegistry = new RunRegistry();
  const testRunKernel = {
    createRun: vi.fn(async (input: { runId: string; sessionId: string; engine: RunEngineRef; now: number; initialEngineCursor?: unknown; initialPendingOperations?: PendingOperation[] }) => {
      const owner = { ownerId: 'test', processInstanceId: 'test-process', epoch: 1, leaseExpiresAt: input.now + 60_000 };
      return {
        owner,
        attempt: {
          runId: input.runId, attempt: 1, processInstanceId: 'test-process', ownerId: 'test',
          ownerEpoch: 1, status: 'active' as const, startedAt: input.now,
        },
        envelope: {
          schemaVersion: DURABLE_RUN_SCHEMA_VERSION, runId: input.runId, sessionId: input.sessionId,
          engine: input.engine, status: 'running' as const, attempt: 1,
          cursor: { nextEventSeq: 1, checkpointSeq: 0, engineCursor: input.initialEngineCursor }, owner,
          pendingOperations: input.initialPendingOperations ?? [], childRuns: [],
          createdAt: input.now, updatedAt: input.now,
        },
      };
    }),
    createNativeRun: vi.fn(async (input: { runId: string; sessionId: string; now: number }) => {
      const owner = { ownerId: 'test', processInstanceId: 'test-process', epoch: 1, leaseExpiresAt: input.now + 60_000 };
      return {
        owner,
        attempt: {
          runId: input.runId, attempt: 1, processInstanceId: 'test-process', ownerId: 'test',
          ownerEpoch: 1, status: 'active' as const, startedAt: input.now,
        },
        envelope: {
          schemaVersion: DURABLE_RUN_SCHEMA_VERSION, runId: input.runId, sessionId: input.sessionId,
          engine: { kind: 'native' as const }, status: 'running' as const, attempt: 1,
          cursor: { nextEventSeq: 1, checkpointSeq: 0 }, owner,
          createdAt: input.now, updatedAt: input.now,
        },
      };
    }),
    heartbeat: vi.fn(async (_runId: string, owner: RunOwnerLease) => owner),
    checkpoint: vi.fn(async (input: DurableCheckpointInput): Promise<RunCheckpoint> => ({
      runId: input.runId,
      checkpointSeq: 1,
      attempt: input.attempt,
      eventSeq: input.events.length,
      status: input.status,
      cursor: { nextEventSeq: 2, checkpointSeq: 1, engineCursor: input.engineCursor },
      state: input.state,
      checksum: 'test-checksum',
      createdAt: input.now,
    })),
    terminal: vi.fn(async () => ({} as never)),
    release: vi.fn(async () => true),
    recoverOnStartup: vi.fn(async () => []),
    prepareOperation: vi.fn((input: PrepareOperationInput) => ({
      runId: input.runId,
      operationId: input.operationId,
      attempt: input.attempt,
      kind: input.kind,
      status: 'prepared' as const,
      idempotencyKey: `stable:${input.runId}:${input.operationId}`,
      sideEffect: true,
      preparedAt: input.now,
      updatedAt: input.now,
    })),
    prepareToolOperation: vi.fn(),
  };

  beforeEach(async () => {
    runRegistry.clear();
    runRegistry.configureDurableKernel(testRunKernel);
    persistedMessages.length = 0;
    persistedMessages.push(
      { id: 'u1', role: 'user', content: 'First prompt', timestamp: 100 },
      { id: 'a1', role: 'assistant', content: 'Paper boat has arrived.', timestamp: 200 },
    );
    inMemorySessionsProjection.clear();
    sessionMessagesProjection.clear();
    sseClients.clear();
    __resetSSEReplayBufferForTests();
    setDbAvailable(true);

    mockCreateAgentLoop.mockImplementation((_config: unknown, onEvent?: (event: { type: string; data: unknown }) => void) => ({
      run: vi.fn(async () => {
        onEvent?.({ type: 'turn_start', data: { turnId: 'turn-2', iteration: 1 } });
        onEvent?.({
          type: 'message',
          data: { id: 'a2', role: 'assistant', content: 'Kite is flying', timestamp: 400 },
        });
      }),
      cancel: vi.fn(),
      steer: vi.fn(),
    }));

    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => null,
      tryGetCLISessionManager: async () => null,
      getSupabaseForSession: async () => null,
    } as Parameters<typeof createAgentRouter>[0]));

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((err) => (err ? reject(err) : resolve()));
        server?.closeAllConnections();
      });
      server = undefined;
    }
  });

  it('broadcasts the pre-persisted user message (with id and attachments) before turn_start to Tab B while excluding Tab A', async () => {
    const tabASSE = fakeSSEResponse();
    const tabBSSE = fakeSSEResponse();
    registerSSEClient(tabASSE.res, false, 'client-tab-a');
    registerSSEClient(tabBSSE.res, false, 'client-tab-b');

    const response = await fetch(`${baseUrl}/api/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CLIENT_INSTANCE_ID_HEADER]: 'client-tab-a',
      },
      body: JSON.stringify({
        sessionId: 'session-cross-tab',
        clientMessageId: 'client-msg-2',
        prompt: "Second sync check: reply with exactly 'Kite is flying'.",
        attachments: [
          {
            id: 'att-note-1',
            type: 'file',
            category: 'text',
            name: 'brief.txt',
            mimeType: 'text/plain',
            size: 18,
            path: '/tmp/brief.txt',
          },
        ],
      }),
    });
    expect(response.ok).toBe(true);
    const directStream = await response.text();

    // Tab A's /api/events connection receives zero mirrored agent:event frames
    expect(parseAgentEvents(tabASSE.frames)).toEqual([]);
    // Tab A's direct /api/run stream has assistant message + agent_complete, not an echoed user message
    expect(directStream).toContain('event: agent_complete');
    expect(directStream).not.toContain('"role":"user"');

    // Tab B's /api/events connection receives user message BEFORE turn_start, with matching clientMessageId & attachment
    const tabBEvents = parseAgentEvents(tabBSSE.frames);
    const userMsgIndex = tabBEvents.findIndex(
      (e) => e.type === 'message' && (e.data as { role?: string })?.role === 'user',
    );
    const turnStartIndex = tabBEvents.findIndex((e) => e.type === 'turn_start');
    expect(userMsgIndex).toBeGreaterThanOrEqual(0);
    expect(turnStartIndex).toBeGreaterThan(userMsgIndex);
    expect(tabBEvents[userMsgIndex]).toMatchObject({
      sessionId: 'session-cross-tab',
      type: 'message',
      data: {
        id: 'client-msg-2',
        role: 'user',
        content: "Second sync check: reply with exactly 'Kite is flying'.",
        attachments: [
          expect.objectContaining({ id: 'att-note-1', name: 'brief.txt' }),
        ],
      },
    });
  });
});
