import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import {
  __resetSSEReplayBufferForTests,
  broadcastSSE,
  getSSEStreamCursor,
  hasInteractiveSSEClient,
  registerSSEClient,
  replayFromCursor,
  sseClients,
} from '../../../src/web/helpers/sse';
import { AgentRunController } from '../../../src/web/routes/agentRunController';
import { registerAdminChannels } from '../../../src/host/ipc/channelAccessPolicy';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import type { AgentEvent, AppSettings } from '../../../src/shared/contract';

function fakeResponse(): { res: Response; frames: string[] } {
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

function parsedFrames(frames: string[]): Array<{ channel: string; args: Record<string, unknown> }> {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)));
}

describe('N-FIX-WEB-CLIENT-FOREIGN-RUN-CARD-NOT-RENDERED: SSE exclusion, direct-run mirror, and presence', () => {
  afterEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
    vi.useRealTimers();
  });

  it('broadcastSSE excludes the originating clientInstanceId on live writes and on replayFromCursor', () => {
    const originator = fakeResponse();
    const otherWindow = fakeResponse();
    registerSSEClient(originator.res, false, 'inst-origin');
    registerSSEClient(otherWindow.res, false, 'inst-other');

    const beforeCursor = getSSEStreamCursor();
    broadcastSSE(
      IPC_CHANNELS.AGENT_EVENT,
      { sessionId: 'sess-1', type: 'turn_start', data: { turn: 1 } },
      { excludeClientInstanceId: 'inst-origin' },
    );

    expect(parsedFrames(originator.frames)).toEqual([]);
    expect(parsedFrames(otherWindow.frames)).toHaveLength(1);
    expect(parsedFrames(otherWindow.frames)[0]).toMatchObject({
      channel: IPC_CHANNELS.AGENT_EVENT,
      args: { sessionId: 'sess-1', type: 'turn_start' },
    });

    // Reconnected originator with the same clientInstanceId must NOT receive excluded events on replay
    const reconnectedOriginator = fakeResponse();
    registerSSEClient(reconnectedOriginator.res, false, 'inst-origin');
    const replayedOriginator = replayFromCursor(reconnectedOriginator.res, beforeCursor);
    expect(replayedOriginator).toBe(0);
    expect(parsedFrames(reconnectedOriginator.frames)).toEqual([]);

    // Reconnected other window DOES receive the replayed event
    const reconnectedOther = fakeResponse();
    registerSSEClient(reconnectedOther.res, false, 'inst-other');
    const replayedOther = replayFromCursor(reconnectedOther.res, beforeCursor);
    expect(replayedOther).toBe(1);
    expect(parsedFrames(reconnectedOther.frames)[0]).toMatchObject({
      channel: IPC_CHANNELS.AGENT_EVENT,
      args: { sessionId: 'sess-1', type: 'turn_start' },
    });
  });

  it('AgentRunController.emitSSE mirrors direct-run events to other windows while excluding originator, and broadcasts to all for external callers', () => {
    const directRes = fakeResponse();
    const originSSE = fakeResponse();
    const observerSSE = fakeResponse();
    registerSSEClient(originSSE.res, false, 'inst-b');
    registerSSEClient(observerSSE.res, false, 'inst-a');

    const rendererOriginated = new AgentRunController({
      res: directRes.res,
      runId: 'run-1',
      sessionId: 'sess-mirror',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: false,
      originClientInstanceId: 'inst-b',
    });

    rendererOriginated.emitAgentEvent({ type: 'turn_start', data: { turn: 1 } } as never);
    rendererOriginated.emitAgentEvent({
      type: 'permission_request',
      data: { id: 'perm-1', sessionId: 'sess-mirror', type: 'file_write', tool: 'Write', timestamp: 1 },
    } as never);
    rendererOriginated.flush();

    // Observer A gets agent:event envelopes for turn_start and permission_request
    const observerEvents = parsedFrames(observerSSE.frames).filter((f) => f.channel === IPC_CHANNELS.AGENT_EVENT);
    expect(observerEvents.map((f) => f.args.type)).toEqual(['turn_start', 'permission_request']);
    // Originator B gets NO agent:event duplicates on /api/events (it consumes its own /api/run stream)
    const originAgentEvents = parsedFrames(originSSE.frames).filter((f) => f.channel === IPC_CHANNELS.AGENT_EVENT);
    expect(originAgentEvents).toEqual([]);
    expect(directRes.frames.join('')).toContain('event: turn_start');
    expect(directRes.frames.join('')).toContain('event: permission_request');

    // External caller (no originClientInstanceId): every /api/events client receives agent:event
    const externalDirect = fakeResponse();
    const externalRun = new AgentRunController({
      res: externalDirect.res,
      runId: 'run-ext',
      sessionId: 'sess-mirror',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: false,
    });
    externalRun.emitAgentEvent({ type: 'turn_start', data: { turn: 2 } } as never);
    externalRun.flush();
    const originAfterExternal = parsedFrames(originSSE.frames).filter((f) => f.channel === IPC_CHANNELS.AGENT_EVENT);
    expect(originAfterExternal.map((f) => f.args.type)).toEqual(['turn_start']);
  });

  it('AgentRunController.emitUserMessage mirrors the persisted user message to peer tabs while excluding originator and keeping direct res clean', () => {
    const directRes = fakeResponse();
    const originSSE = fakeResponse();
    const peerSSE = fakeResponse();
    registerSSEClient(originSSE.res, false, 'inst-tab-a');
    registerSSEClient(peerSSE.res, false, 'inst-tab-b');

    const controller = new AgentRunController({
      res: directRes.res,
      runId: 'run-user-mirror',
      sessionId: 'sess-cross-tab',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: false,
      originClientInstanceId: 'inst-tab-a',
    });

    controller.emitUserMessage({
      id: 'msg-user-2',
      role: 'user',
      content: 'Second sync check',
      timestamp: 1700000000000,
      attachments: [{ id: 'att-1', type: 'file', category: 'text', name: 'note.txt', path: '/tmp/note.txt' }],
      sessionId: 'sess-cross-tab',
    });

    // Direct /api/run stream for Tab A must not get an echoed user message frame
    expect(directRes.frames).toEqual([]);
    // Tab A /api/events must be excluded
    expect(parsedFrames(originSSE.frames)).toEqual([]);
    // Tab B /api/events receives the mirrored user message with same id and attachments
    const peerEvents = parsedFrames(peerSSE.frames).filter((f) => f.channel === IPC_CHANNELS.AGENT_EVENT);
    expect(peerEvents).toHaveLength(1);
    expect(peerEvents[0].args).toMatchObject({
      sessionId: 'sess-cross-tab',
      type: 'message',
      data: {
        id: 'msg-user-2',
        role: 'user',
        content: 'Second sync check',
        attachments: [{ id: 'att-1', name: 'note.txt' }],
      },
    });

    // Queued drain / host-owned turn (mirrorToBroadcast: true) broadcasts to everyone AND writes to sink res
    const sinkRes = fakeResponse();
    const drainController = new AgentRunController({
      res: sinkRes.res,
      runId: 'run-drain',
      sessionId: 'sess-cross-tab',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: true,
    });
    drainController.emitUserMessage({
      id: 'msg-user-3',
      role: 'user',
      content: 'Queued message',
      timestamp: 1700000001000,
      sessionId: 'sess-cross-tab',
    });
    expect(sinkRes.frames.join('')).toContain('event: message');
    expect(parsedFrames(originSSE.frames).filter((f) => f.channel === IPC_CHANNELS.AGENT_EVENT)).toHaveLength(1);
  });

  it('hasInteractiveSSEClient counts only connections that can receive agent:event and agent:permission-sync', () => {
    expect(hasInteractiveSSEClient()).toBe(false);

    // By default, neither channel is admin-only, so a standard SSE client counts
    const standardClient = fakeResponse();
    registerSSEClient(standardClient.res, false, 'inst-std');
    expect(hasInteractiveSSEClient()).toBe(true);

    // If agent:event is marked admin-only, a non-admin client must NOT count as present
    const unregister = registerAdminChannels([IPC_CHANNELS.AGENT_EVENT]);
    try {
      expect(hasInteractiveSSEClient()).toBe(false);
      const adminClient = fakeResponse();
      registerSSEClient(adminClient.res, true, 'inst-admin');
      expect(hasInteractiveSSEClient()).toBe(true);
    } finally {
      unregister();
    }
  });

  it('OrchestratorPermissionIsland takes the no-surface fail-closed timeout path when no SSE client is present', async () => {
    vi.useFakeTimers();
    const events: AgentEvent[] = [];
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({
        permissions: {
          autoApprove: { read: true, write: false, execute: false, network: false },
          devModeAutoApprove: false,
        },
      }) as unknown as AppSettings,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => hasInteractiveSSEClient(),
      onEvent: (event) => events.push(event),
    });

    expect(hasInteractiveSSEClient()).toBe(false);
    const decisionPromise = island.requestPermission({
      id: 'perm-no-surface',
      sessionId: 'sess-no-surface',
      type: 'file_write',
      tool: 'Write',
      forceConfirm: true,
      details: { path: '/tmp/outside.md' },
      timestamp: Date.now(),
    } as Parameters<typeof island.requestPermission>[0]);

    // Advance past the unattended fail-closed timeout (60s)
    await vi.advanceTimersByTimeAsync(65_000);
    const decision = await decisionPromise;

    expect(decision.approved).toBe(false);
    const resolvedEvent = events.find(
      (e) => e.type === 'permission_request' && (e.data as { resolved?: boolean }).resolved === true,
    );
    expect(resolvedEvent).toBeDefined();
    expect((resolvedEvent?.data as { decision?: string }).decision).toBe('timeout');
  });
});
