import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Session } from '../../../src/shared/contract';
import { EventBatcher } from '../../../src/host/agent/eventBatcher';
import { emitAssistantMessageDelta } from '../../../src/host/agent/runtime/contextAssembly/inferenceArtifactRepair';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { createDocumentEvidenceStream } from '../../../src/host/agent/runtime/documentEvidenceStream';
import { createNarrationHold } from '../../../src/host/agent/runtime/narrationSuppression';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getApplicationRunRegistry } from '../../../src/host/app/applicationRunRegistry';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { registerActiveStreamBatchParticipant, drainActiveRunStreamBeforeSnapshotRead } from '../../../src/host/session/activeStreamBatchRegistry';
import { withBackgroundPrimaryRun } from '../../../src/host/session/backgroundSettlementHold';
import {
  loadStreamSnapshot,
  saveStreamSnapshot,
} from '../../../src/host/session/streamSnapshot';
import { createTurnStreamSnapshotCapture } from '../../../src/host/session/turnStreamSnapshotCapture';
import { mergeStreamSnapshotIntoMessages } from '../../../src/renderer/utils/streamRecoveryMessage';
import {
  createAgentRunSSEBatcher,
  resetAgentRunSSESequencesForTests,
} from '../../../src/web/helpers/agentRunSSEBatcher';
import { createSessionsRouter } from '../../../src/web/routes/sessions';
import { createWebSessionContext } from '../../../src/web/sessionDomainHandler';

const { restoreSessionMock, getSessionMock } = vi.hoisted(() => ({
  restoreSessionMock: vi.fn(),
  getSessionMock: vi.fn(),
}));

vi.mock('../../../src/host/services', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionManager: () => ({
    restoreSession: restoreSessionMock,
    getSession: getSessionMock,
  }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionManager: () => ({
    restoreSession: restoreSessionMock,
    getSession: getSessionMock,
  }),
}));

vi.mock('../../../src/host/session/modelOverridePersistence', async (importOriginal) => ({
  ...(await importOriginal()),
  rehydrateModelOverrideFromSession: vi.fn(),
  persistModelOverride: vi.fn(),
  clearPersistedModelOverride: vi.fn(),
}));

vi.mock('../../../src/host/services/surfaceExecution/UserBrowserLinkService', async (importOriginal) => ({
  ...(await importOriginal()),
  getUserBrowserLinkService: () => ({
    end: vi.fn(async () => undefined),
  }),
}));

vi.mock('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter', async (importOriginal) => ({
  ...(await importOriginal()),
  getManagedBrowserProviderAdapter: () => ({
    activateConversationResumeState: vi.fn(),
  }),
}));

function makeRestoredSession(sessionId: string, workingDirectory: string): Session & { messages: [] } {
  return {
    id: sessionId,
    title: 'Active stream session',
    modelConfig: {
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      apiKey: '',
      maxTokens: 8192,
    },
    workingDirectory,
    status: 'running',
    createdAt: 1,
    updatedAt: 2,
    messages: [],
  };
}

function makeDeltaCtx(turn: TurnState, sessionId: string, onEvent: (event: AgentEvent) => void): ContextAssemblyCtx {
  return {
    runtime: {
      sessionId,
      turn,
      onEvent,
    },
  } as unknown as ContextAssemblyCtx;
}

describe('stream snapshot watermark capture and active-run batch draining', () => {
  let workspaceDir: string;
  let dataDir: string;
  let priorDataDir: string | undefined;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    workspaceDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-stream-ws-')));
    dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-stream-data-')));
    priorDataDir = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });

  afterEach(() => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    resetAgentRunSSESequencesForTests();
    if (priorDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = priorDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('drains only the selected active run pending batches before reading recovery snapshot across lifecycle, web REST, and web decoration paths', async () => {
    vi.useFakeTimers();
    const registry = getApplicationRunRegistry();
    const targetSessionId = 'session-target';
    const otherSessionId = 'session-other';

    const targetHandle = registry.start({ sessionId: targetSessionId, workspace: workspaceDir });
    const otherHandle = registry.start({ sessionId: otherSessionId, workspace: workspaceDir });
    cleanups.push(() => registry.unregister(targetHandle.context.runId, targetHandle));
    cleanups.push(() => registry.unregister(otherHandle.context.runId, otherHandle));

    const trace: string[] = [];
    const targetTurn = new TurnState();
    targetTurn.beginRun('汇总周报');
    targetTurn.beginTurn('turn-target-1', 'span-1');

    type SequencedSessionEvent = AgentEvent & { sessionId: string };
    const sharedHostBatcher = new EventBatcher<SequencedSessionEvent>({
      flushInterval: 16,
      maxBatchSize: 50,
      onFlush: (events) => {
        for (const event of events) {
          const data = event.data as { deltaSeq?: number; text?: string };
          trace.push(`host-flush:${event.sessionId}:seq=${String(data.deltaSeq)}:${data.text ?? ''}`);
        }
      },
    });
    cleanups.push(() => sharedHostBatcher.destroy());
    cleanups.push(registerActiveStreamBatchParticipant({
      matchesRun(target) {
        return registry.getBySessionId(target.sessionId)?.context.runId === target.runId;
      },
      seal(target) {
        sharedHostBatcher.sealMatching((meta) => meta.sessionId === target.sessionId);
      },
      flush(target) {
        sharedHostBatcher.flushMatching((event) => event.sessionId === target.sessionId);
      },
    }));

    const capture = createTurnStreamSnapshotCapture({
      sessionId: targetSessionId,
      runId: targetHandle.context.runId,
      workingDirectory: workspaceDir,
      turn: targetTurn,
    });
    cleanups.push(() => capture.dispose());

    const targetCtx = makeDeltaCtx(targetTurn, targetSessionId, (event) => {
      sharedHostBatcher.emit({ ...event, sessionId: targetSessionId });
    });

    const otherTurn = new TurnState();
    otherTurn.beginRun('其他会话任务');
    otherTurn.beginTurn('turn-other-1', 'span-other');
    const otherCtx = makeDeltaCtx(otherTurn, otherSessionId, (event) => {
      sharedHostBatcher.emit({ ...event, sessionId: otherSessionId });
    });

    emitAssistantMessageDelta(targetCtx, 'content', '第一句已流出。');
    emitAssistantMessageDelta(otherCtx, 'content', '其他会话未刷新批次。');
    trace.push(`before-lifecycle-load:flushed=${String(trace.length)}`);

    restoreSessionMock.mockImplementation(async (id: string) => makeRestoredSession(id, workspaceDir));
    getSessionMock.mockImplementation(async (id: string) => makeRestoredSession(id, workspaceDir));

    const lifecycle = new SessionLifecycleAppService({
      getTaskManager: () => ({
        setCurrentSessionId: vi.fn(),
        setSessionContextIfIdle: vi.fn(() => false),
        getOrCreateCurrentOrchestrator: vi.fn(() => null),
        cleanup: vi.fn(),
      }) as never,
      getConfigService: () => ({}) as never,
      getCurrentSessionId: () => null,
      setCurrentSessionId: vi.fn(),
      getWorkingDirectory: () => workspaceDir,
    });

    const loadedFromLifecycle = await lifecycle.loadSession(targetSessionId);
    trace.push(`lifecycle-read:deltaSeq=${String(loadedFromLifecycle.streamSnapshot?.deltaSeq)}:${loadedFromLifecycle.streamSnapshot?.content ?? ''}`);

    // Target session's pending batch flushed synchronously BEFORE loadSession returned,
    // while otherSession's batch remained buffered in the shared batcher.
    expect(loadedFromLifecycle.streamSnapshot).toMatchObject({
      sessionId: targetSessionId,
      runId: targetHandle.context.runId,
      turnId: 'turn-target-1',
      content: '第一句已流出。',
      deltaSeq: 1,
    });
    expect(trace).toEqual([
      'before-lifecycle-load:flushed=0',
      'host-flush:session-target:seq=1:第一句已流出。',
      'lifecycle-read:deltaSeq=1:第一句已流出。',
    ]);

    // Web decoration load path + createAgentRunSSEBatcher selective drain:
    const sseWrites: Array<{ sessionId: string; deltaSeq?: number; text?: string }> = [];
    const targetSSEBatcher = createAgentRunSSEBatcher((_event, data) => {
      const payload = data as { sessionId: string; deltaSeq?: number; text?: string };
      sseWrites.push(payload);
      trace.push(`sse-flush:${payload.sessionId}:seq=${String(payload.deltaSeq)}:${payload.text ?? ''}`);
    }, targetSessionId);
    const otherSSEBatcher = createAgentRunSSEBatcher((_event, data) => {
      const payload = data as { sessionId: string; deltaSeq?: number; text?: string };
      sseWrites.push(payload);
      trace.push(`sse-flush:${payload.sessionId}:seq=${String(payload.deltaSeq)}:${payload.text ?? ''}`);
    }, otherSessionId);
    cleanups.push(() => targetSSEBatcher.destroy());
    cleanups.push(() => otherSSEBatcher.destroy());

    const webTargetCtx = makeDeltaCtx(targetTurn, targetSessionId, (event) => targetSSEBatcher.emit(event));
    const webOtherCtx = makeDeltaCtx(otherTurn, otherSessionId, (event) => otherSSEBatcher.emit(event));
    emitAssistantMessageDelta(webTargetCtx, 'content', '第二句在SSE缓冲。');
    emitAssistantMessageDelta(webOtherCtx, 'content', '其他会话SSE缓冲。');

    const webCtx = createWebSessionContext({
      getDbAvailable: () => true,
      hasActiveRun: (id) => registry.hasSession(id),
      getCurrentSessionId: () => targetSessionId,
      setCurrentSessionId: vi.fn(),
      getDurableRunReadService: () => undefined,
    });
    const decorated = makeRestoredSession(targetSessionId, workspaceDir);
    await webCtx.decorateLoadedSession(decorated);
    trace.push(`web-decorate-read:deltaSeq=${String(decorated.streamSnapshot?.deltaSeq)}:${decorated.streamSnapshot?.content ?? ''}`);

    expect(decorated.streamSnapshot).toMatchObject({
      sessionId: targetSessionId,
      turnId: 'turn-target-1',
      content: '第一句已流出。第二句在SSE缓冲。',
      deltaSeq: 2,
    });
    expect(sseWrites).toHaveLength(1);
    expect(sseWrites[0]).toMatchObject({
      sessionId: targetSessionId,
      deltaSeq: 2,
      text: '第二句在SSE缓冲。',
    });

    // Web REST GET /api/sessions/:id path:
    emitAssistantMessageDelta(webTargetCtx, 'content', '第三句经REST读取前排空。');
    vi.useRealTimers();
    const app = express();
    app.use('/api', createSessionsRouter({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      tryGetSessionManager: async () => ({
        restoreSession: restoreSessionMock,
        listSessions: vi.fn(async () => []),
      }) as never,
      getSupabaseForSession: async () => null,
      hasActiveRun: (id) => registry.hasSession(id),
    }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => { server.close(); });
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${String(port)}/api/sessions/${targetSessionId}`);
    const body = await response.json() as {
      success: boolean;
      data?: Session & { activeRun?: boolean };
    };
    trace.push(`web-rest-read:deltaSeq=${String(body.data?.streamSnapshot?.deltaSeq)}:${body.data?.streamSnapshot?.content ?? ''}`);

    expect(body.success).toBe(true);
    expect(body.data?.streamSnapshot).toMatchObject({
      sessionId: targetSessionId,
      turnId: 'turn-target-1',
      content: '第一句已流出。第二句在SSE缓冲。第三句经REST读取前排空。',
      deltaSeq: 3,
    });
    expect(sseWrites).toHaveLength(2);
    expect(sseWrites[1]).toMatchObject({
      sessionId: targetSessionId,
      deltaSeq: 3,
      text: '第三句经REST读取前排空。',
    });
    // Other session's SSE batch is still untouched until its own flush!
    expect(sseWrites.some((entry) => entry.sessionId === otherSessionId)).toBe(false);
    otherSSEBatcher.flush();
    expect(sseWrites.some((entry) => entry.sessionId === otherSessionId)).toBe(true);
  });

  it('prevents a coalesced batch buffered across a periodic snapshot write from straddling the published watermark in both timing orders', () => {
    vi.useFakeTimers();
    const registry = getApplicationRunRegistry();
    const sessionId = 'session-straddle';
    const handle = registry.start({ sessionId, workspace: workspaceDir });
    cleanups.push(() => registry.unregister(handle.context.runId, handle));

    const flushed: Array<{ deltaSeq?: number; text?: string }> = [];
    const sseBatcher = createAgentRunSSEBatcher((_event, data) => {
      flushed.push(data as { deltaSeq?: number; text?: string });
    }, sessionId);
    cleanups.push(() => sseBatcher.destroy());

    const turn = new TurnState();
    turn.beginRun('整理24条工作流');
    turn.beginTurn('turn-straddle', 'span-straddle');
    const capture = createTurnStreamSnapshotCapture({
      sessionId,
      runId: handle.context.runId,
      workingDirectory: workspaceDir,
      turn,
    });
    cleanups.push(() => capture.dispose());
    const ctx = makeDeltaCtx(turn, sessionId, (event) => sseBatcher.emit(event));

    // Timing order 1: delta 1 buffered -> periodic snapshot captured (sealing batch at seq 1) ->
    // delta 2 buffered before 16ms timer -> timer flushes two non-straddling batches.
    emitAssistantMessageDelta(ctx, 'content', '前置段落。');
    capture.onSnapshot({
      content: '前置段落。尚未放出的原厂尾巴',
      reasoning: '',
      toolCalls: [],
      estimatedTokens: 6,
      timestamp: 1_000,
      isFinal: false,
    });
    emitAssistantMessageDelta(ctx, 'content', '后置段落。');
    expect(flushed).toHaveLength(0);

    vi.advanceTimersByTime(16);
    expect(flushed).toHaveLength(2);
    expect(flushed[0]).toMatchObject({ deltaSeq: 1, text: '前置段落。' });
    expect(flushed[1]).toMatchObject({ deltaSeq: 2, text: '后置段落。' });

    // Timing order 2: deltas 3 and 4 buffered -> snapshot written at seq 3 via saveStreamSnapshot,
    // delta 4 buffered after snapshot write -> loadStreamSnapshot drains before timer fires.
    capture.dispose();
    emitAssistantMessageDelta(ctx, 'content', '第三段。');
    saveStreamSnapshot({
      content: turn.emittedDeltaContent,
      reasoning: '',
      deltaSeq: turn.messageDeltaSeq,
      toolCalls: [],
      estimatedTokens: 10,
      timestamp: 2_000,
      isFinal: false,
    }, {
      workingDir: workspaceDir,
      sessionId,
      runId: handle.context.runId,
      turnId: turn.currentTurnId,
    });
    emitAssistantMessageDelta(ctx, 'content', '第四段。');
    expect(flushed).toHaveLength(2);

    const snapshot = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
    expect(flushed).toHaveLength(4);
    expect(flushed[2]).toMatchObject({ deltaSeq: 3, text: '第三段。' });
    expect(flushed[3]).toMatchObject({ deltaSeq: 4, text: '第四段。' });
    // Read never fabricates deltaSeq from the current turn counter (which is 4): it keeps the
    // exact watermark (3) and bytes stamped when that snapshot was captured.
    expect(snapshot).toMatchObject({
      sessionId,
      runId: handle.context.runId,
      turnId: 'turn-straddle',
      content: '前置段落。后置段落。第三段。',
      deltaSeq: 3,
    });
  });

  it('captures renderer-visible content and reasoning together with their watermark when raw provider snapshots lead narrationHold and preserves identity across B2 retry', () => {
    const sessionId = 'session-narration';
    const runId = 'run-narration-1';
    const turn = new TurnState();
    turn.beginRun('请帮我总结项目周报');
    turn.beginTurn('turn-narration-1', 'span-1');

    const emittedEvents: AgentEvent[] = [];
    const ctx = makeDeltaCtx(turn, sessionId, (event) => emittedEvents.push(event));
    const narrationHold = createNarrationHold(
      turn.runUserPrompt,
      (text) => emitAssistantMessageDelta(ctx, 'content', text),
    );
    const evidenceStream = createDocumentEvidenceStream([], narrationHold.emit);
    const pushContent = (chunk: string) => {
      turn.appendStreamedContent(chunk);
      evidenceStream.push(chunk);
    };

    const capture = createTurnStreamSnapshotCapture({
      sessionId,
      runId,
      workingDirectory: workspaceDir,
      turn,
    });
    cleanups.push(() => capture.dispose());

    // Emit reasoning (seq 1), then push held English narration ("Let me check the file")
    // that raw provider snapshot already accumulated but narrationHold/evidenceStream holds back.
    emitAssistantMessageDelta(ctx, 'reasoning', '先核对24条工作流清单。');
    pushContent('Let me read the weekly report first');

    capture.onSnapshot({
      content: 'Let me read the weekly report first',
      reasoning: '先核对24条工作流清单。多余未发思考',
      toolCalls: [{ id: 'call_read_1', name: 'Read', arguments: '{"file_path":"项目周报.md"}' }],
      estimatedTokens: 15,
      timestamp: 1_500,
      isFinal: false,
    });

    // Dispose active capture momentarily to read the exact persisted periodic file on disk
    // without triggering another pre-read sync.
    capture.dispose();
    const whileHeld = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
    expect(whileHeld).toMatchObject({
      sessionId,
      runId,
      turnId: 'turn-narration-1',
      content: '',
      reasoning: '先核对24条工作流清单。',
      deltaSeq: 1,
    });

    // Now Chinese prose releases through evidenceStream + narrationHold (seq 2 and seq 3),
    // then a B2 retry resets per-segment streamed bytes while preserving runId, turnId, and monotonic seq.
    const captureAfterRelease = createTurnStreamSnapshotCapture({
      sessionId,
      runId,
      workingDirectory: workspaceDir,
      turn,
    });
    cleanups.push(() => captureAfterRelease.dispose());

    pushContent('。下面整理24条工作流的交接重点。');
    expect(emittedEvents).toHaveLength(2);
    captureAfterRelease.onSnapshot({
      content: 'Let me read the weekly report first。下面整理24条工作流的交接重点。未完半句',
      reasoning: '先核对24条工作流清单。',
      toolCalls: [],
      estimatedTokens: 28,
      timestamp: 2_500,
      isFinal: false,
    });

    const afterChineseRelease = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
    expect(afterChineseRelease).toMatchObject({
      sessionId,
      runId,
      turnId: 'turn-narration-1',
      content: 'Let me read the weekly report first。下面整理24条工作流的交接重点。',
      reasoning: '先核对24条工作流清单。',
      deltaSeq: 2,
    });

    // Simulate B2 retry (persistStreamedPartialBeforeResend -> turn.resetStreamedContent()):
    // segment bytes reset, while runId, turnId, and monotonic deltaSeq continue at 3.
    turn.resetStreamedContent();
    const retryNarrationHold = createNarrationHold(
      turn.runUserPrompt,
      (text) => emitAssistantMessageDelta(ctx, 'content', text),
    );
    const retryEvidence = createDocumentEvidenceStream([], retryNarrationHold.emit);
    retryEvidence.push('续接后的剩余6条待办说明。');
    captureAfterRelease.onSnapshot({
      content: '续接后的剩余6条待办说明。半截尾巴',
      reasoning: '',
      toolCalls: [],
      estimatedTokens: 12,
      timestamp: 3_500,
      isFinal: false,
    });

    const afterRetryReload = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
    expect(afterRetryReload).toMatchObject({
      sessionId,
      runId,
      turnId: 'turn-narration-1',
      content: '续接后的剩余6条待办说明。',
      reasoning: '',
      deltaSeq: 3,
      streamSegment: 1,
      segmentBaseDeltaSeq: 2,
    });
  });

  it('anchors pre-read capture sync timestamps to turn start rather than read-time Date.now() and drains foreground batchers even when a background primary run coexists', async () => {
    vi.useFakeTimers();
    const sessionId = 'session-timestamp-anchor';
    const registry = getApplicationRunRegistry();
    const handle = registry.start({ sessionId, workspace: workspaceDir });
    cleanups.push(() => registry.unregister(handle.context.runId, handle));

    vi.setSystemTime(new Date(1_000));
    const turn = new TurnState();
    turn.beginRun('汇总周报');
    turn.beginTurn('turn-anchor-1', 'span-anchor-1');

    const capture = createTurnStreamSnapshotCapture({
      sessionId,
      runId: handle.context.runId,
      workingDirectory: workspaceDir,
      turn,
    });
    cleanups.push(() => capture.dispose());

    const ctx = makeDeltaCtx(turn, sessionId, () => {});
    emitAssistantMessageDelta(ctx, 'content', '正在输出前半段回答。');

    // User queues a newer user message at t=2000 while turn-anchor-1 (started at t=1000) is still streaming;
    // reading the snapshot later at t=3000 must keep snapshot.timestamp anchored at t=1000 (< 2000).
    vi.setSystemTime(new Date(3_000));
    const snapshot = loadStreamSnapshot({ workingDir: workspaceDir, sessionId });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.timestamp).toBe(1_000);

    const hydrated = mergeStreamSnapshotIntoMessages([
      { id: 'u-1', role: 'user', content: '第一轮问题', timestamp: 900 },
      { id: 'u-2', role: 'user', content: '流式期间插入的下一条问题', timestamp: 2_000 },
    ], snapshot, true);
    expect(hydrated.map((m) => m.id)).toEqual(['u-1', 'turn-anchor-1', 'u-2']);

    // Also verify createAgentRunSSEBatcher does not flush when registry has no active run for its session:
    const idleSessionId = 'session-no-active-run';
    const idleFlushed: unknown[] = [];
    const idleSSEBatcher = createAgentRunSSEBatcher((_type, data) => {
      idleFlushed.push(data);
    }, idleSessionId);
    cleanups.push(() => idleSSEBatcher.destroy());
    idleSSEBatcher.emit({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'content',
        op: 'append',
        text: '无活跃run时不误冲',
        turnId: 't-idle',
        messageId: 't-idle',
        deltaSeq: 1,
      },
    });
    drainActiveRunStreamBeforeSnapshotRead({
      workspace: workspaceDir,
      sessionId: idleSessionId,
      runId: 'run-nonexistent',
    });
    expect(idleFlushed).toHaveLength(0);

    // Foreground SSE batcher still flushes when a background primary run coexists on the same session:
    const fgFlushed: unknown[] = [];
    const fgSSEBatcher = createAgentRunSSEBatcher((_type, data) => {
      fgFlushed.push(data);
    }, sessionId);
    cleanups.push(() => fgSSEBatcher.destroy());
    fgSSEBatcher.emit({
      type: 'message_delta',
      data: {
        role: 'assistant',
        path: 'content',
        op: 'append',
        text: '前台批次在后台primary并存时仍正常排空。',
        turnId: 'turn-anchor-1',
        messageId: 'turn-anchor-1',
        deltaSeq: 2,
      },
    });
    await withBackgroundPrimaryRun(sessionId, 'run-bg-primary-coexisting', async () => {
      drainActiveRunStreamBeforeSnapshotRead({
        workspace: workspaceDir,
        sessionId,
        runId: handle.context.runId,
      });
    });
    expect(fgFlushed).toHaveLength(1);
  });
});
