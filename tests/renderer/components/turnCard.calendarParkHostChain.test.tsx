// @vitest-environment jsdom
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { Router } from 'express';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { PermissionDecisionInput } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';
import type { PassiveBridge, PromptingBridge } from '../../../src/host/permissions/envAssist/probes/types';
import type { TaskManager } from '../../../src/host/task';

type StreamEvent = AgentEvent & { sessionId?: string };

const hostBridge = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  sessions: null as SessionRepository | null,
  passiveBridge: null as PassiveBridge | null,
  recordEvent: (_event: StreamEvent) => {},
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => hostBridge.db,
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => hostBridge.sessions?.getMessages(sessionId) ?? [],
    addMessageToSession: async (sessionId: string, message: Message) => {
      const repo = hostBridge.sessions;
      if (!repo) throw new Error('SessionRepository not initialized');
      try {
        repo.addMessage(sessionId, message);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (!text.includes('UNIQUE constraint failed: messages.id')) throw error;
        repo.updateMessage(message.id, message, sessionId);
      }
    },
    updateMessage: async (messageId: string, updates: Partial<Message>) => {
      hostBridge.sessions?.updateMessage(messageId, updates);
    },
  }),
}));
vi.mock('../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (_sessionId: string, event: AgentEvent) => {
    hostBridge.recordEvent({ ...event, sessionId: _sessionId });
  },
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({
  canOpenEnvSettings: () => true,
  openEnvSettings: vi.fn(async () => true),
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => (hostBridge.passiveBridge ? ({} as never) : null),
}));
vi.mock('../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => hostBridge.passiveBridge,
}));

import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../src/host/services/core/database/indexes';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutionEventRepository } from '../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { getApplicationRunRegistry } from '../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { finalizeOrParkDurableRun } from '../../../src/host/agent/orchestrator/durableRunTerminal';
import { clearParkedCallApprovals } from '../../../src/host/permissions/parkedCallApproval';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { resetToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { calendarModule } from '../../../src/host/tools/modules/connectors/calendar';
import { CalendarFailure } from '../../../src/host/connectors/native/calendar';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { registerAgentContinueRoute } from '../../../src/web/routes/registerAgentContinueRoute';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../src/host/runtime/envResumeWaiter';
import { ENV_RESUME_POLL_INTERVAL_MS } from '../../../src/shared/constants/envResume';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../src/host/platform';
import { createLogger } from '../../../src/host/services/infra/logger';
import { makeEngine } from '../../unit/host/runtime/envResumeContext';

import { applyConversationStreamEvent, type ConversationStreamState } from '../../../src/renderer/hooks/agent/effects/useConversationStreamEffects';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { formatTurnDuration } from '../../../src/renderer/utils/toolStepGrouping';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useEnvAssistStore } from '../../../src/renderer/stores/envAssistStore';

const TOMORROW_ARGS = {
  action: 'list_events',
  from_local: '2026-12-17 00:00',
  to_local: '2026-12-17 23:59',
};
const TOMORROW_EVENT = {
  calendar: 'Work',
  title: 'Tomorrow design review',
  startAtMs: Date.parse('2026-12-17T10:00:00Z'),
  endAtMs: Date.parse('2026-12-17T11:00:00Z'),
};
const USER_PROMPT = '明天日历上有什么安排';
const FINAL_REPLY = '明天（12月17日）日历上有 1 项安排：10:00–11:00 Tomorrow design review（Work）。';

describe('calendar perm_calendars park -> 161s delayed grant -> auto-resume host-to-UI chain', () => {
  const cleanups: Array<() => void> = [];
  const runId = 'cal-chain-run';
  const sessionId = 'cal-chain-session';

  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({
      disclosureLevel: 'simple',
      language: 'zh',
      processingSessionIds: new Set(),
      isProcessing: false,
    });
    useSessionStore.setState({ currentSessionId: sessionId, messages: [], sessions: [] });
    useEnvAssistStore.setState({ notices: {} });
  });

  afterEach(() => {
    cleanup();
    while (cleanups.length > 0) cleanups.pop()?.();
    registerEnvResumeContinuer(null);
    clearEnvResumeWaiter(runId);
    clearParkedCallApprovals(runId);
    bindToolGrantDatabase(null, true);
    resetToolResolver();
    hostBridge.db = {};
    hostBridge.sessions = null;
    hostBridge.passiveBridge = null;
    hostBridge.recordEvent = () => {};
    useSessionStore.setState({ currentSessionId: null, messages: [], sessions: [] });
    useEnvAssistStore.setState({ notices: {} });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs production SQLite host park + 161s grant + auto-resume and renders active duration and completed calendar header in live and reload views', async () => {
    const t0 = Date.parse('2026-12-16T16:00:00Z');
    vi.setSystemTime(t0);

    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'cal-park-host-chain-')));
    const db = new Database(':memory:');
    const logger = createLogger('CalendarParkHostChainTest');
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    applyIndexes(db);
    bindToolGrantDatabase(db, true);

    const sessions = new SessionRepository(db);
    const toolEvents = new ToolExecutionEventRepository(db);
    const durableRepo = new DurableRunRepository(db);
    durableRepo.migrate();
    hostBridge.sessions = sessions;

    const registry = getApplicationRunRegistry();
    registry.clear();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: durableRepo,
      ownerId: 'cal-chain-host',
      processInstanceId: `cal-chain-proc-${process.pid}`,
      leaseDurationMs: 120_000,
    }));

    const tcc = { status: 0 as 0 | 2 | 3 };
    let connectorCalls = 0;
    const permissionRequests: Array<{ tool: string; details: Record<string, unknown> }> = [];
    const decisions: PermissionDecisionInput[] = [];
    const recordedEvents: Array<{ event: StreamEvent; at: number }> = [];
    const recordEvent = (event: StreamEvent) => {
      recordedEvents.push({ event: structuredClone(event), at: Date.now() });
    };
    hostBridge.recordEvent = recordEvent;

    const noAppleEvents = async (): Promise<never> => {
      throw new Error('calendar must not touch Apple events');
    };
    const passiveBridge: PassiveBridge = {
      AXIsProcessTrusted: async () => false,
      CGPreflightScreenCaptureAccess: async () => false,
      IOHIDCheckAccess: async () => 1,
      AEDeterminePermissionToAutomateTarget: noAppleEvents,
      EKAuthorizationStatusForEvents: async () => tcc.status,
    };
    const grantBridge: PromptingBridge = {
      requestAccessibility: async () => undefined,
      CGRequestScreenCaptureAccess: async () => undefined,
      IOHIDRequestAccess: async () => undefined,
      AEDeterminePermissionToAutomateTarget: noAppleEvents,
      requestFullAccessToEvents: async () => {
        tcc.status = 3;
      },
    };
    hostBridge.passiveBridge = passiveBridge;

    const protocol = getProtocolRegistry();
    const hadCalendarTool = protocol.has('calendar');
    const prevConnector = getConnectorRegistry().get('calendar');
    if (!hadCalendarTool) {
      protocol.register(calendarSchema, async () => calendarModule);
    }
    getConnectorRegistry().register({
      id: 'calendar',
      label: 'Calendar',
      capabilities: ['get_status', 'list_calendars', 'list_events'],
      getStatus: async () => ({ connected: tcc.status === 3, capabilities: ['list_events'] }),
      execute: async (action) => {
        connectorCalls++;
        if (tcc.status !== 3) throw new CalendarFailure('not_authorized');
        if (action === 'list_calendars') return { data: ['Work'] };
        return { data: [TOMORROW_EVENT] };
      },
    });

    cleanups.push(() => {
      registry.clear();
      db.close();
      getConnectorRegistry().unregister('calendar');
      if (prevConnector) getConnectorRegistry().register(prevConnector);
      if (!hadCalendarTool) protocol.unregister('calendar');
      rmSync(workspace, { recursive: true, force: true });
    });

    const previousSink = getToolLedgerSink();
    cleanups.push(() => setToolLedgerSink(previousSink));
    setToolLedgerSink({
      appendToolExecutionBegin: (input) => toolEvents.appendBegin(input),
      appendToolExecutionComplete: (input) => toolEvents.appendComplete(input),
      appendPermissionDecision: (input) => { decisions.push(input); },
    });

    hostBridge.db = {
      getDb: () => db,
      getSession: (id: string) => sessions.getSession(id),
      getMessages: (id: string) => sessions.getMessages(id),
      getToolExecutionsBySession: (id: string) => toolEvents.getBySession(id),
      addMessage: (id: string, message: Message, opts?: Parameters<typeof sessions.addMessage>[2]) => sessions.addMessage(id, message, opts),
      updateMessage: (id: string, updates: Partial<Message>, sid?: string) => sessions.updateMessage(id, updates, sid),
      appendToolExecutionComplete: (input: Parameters<typeof toolEvents.appendComplete>[0]) => toolEvents.appendComplete(input),
    };

    const sourceId = 'cal-chain-user-1';
    const assistantCallMsgId = 'cal-chain-assistant-1';
    const turn1Id = 'turn-1';
    const turn2Id = 'cal-chain-turn-2';
    const finalMsgId = 'cal-chain-assistant-final';
    const toolCallId = 'cal-chain-call-1';

    let resumes = 0;
    let resumeInflight: Promise<unknown> = Promise.resolve();
    let finalAt = 0;

    const tasks = {
      getSessionState: () => ({ status: 'idle' }),
      resumeExistingDurableRun: async (_sid: string, resumedRunId: string, history: Message[]) => {
        const running = (async () => {
          resumes++;
          expect(resumedRunId).toBe(runId);
          // Replayed calendar result is already persisted in history passed into the resumed model turn.
          const replayedInHistory = history
            .flatMap((m) => m.toolResults ?? [])
            .find((r) => r.toolCallId === toolCallId);
          expect(replayedInHistory?.success).toBe(true);
          expect(replayedInHistory?.output).toContain(TOMORROW_EVENT.title);

          sessions.updateSession(sessionId, { status: 'running', updatedAt: Date.now() });
          const resumedHandle = registry.adoptRecoveredRun({ runId, sessionId, workspace, cwd: workspace });
          recordEvent({ type: 'turn_start', data: { turnId: turn2Id } });

          await vi.advanceTimersByTimeAsync(4_000);
          finalAt = Date.now();
          const finalReply: Message = {
            id: finalMsgId,
            role: 'assistant',
            content: FINAL_REPLY,
            timestamp: finalAt,
            metadata: { correlation: { turnId: turn2Id } },
          };
          sessions.addMessage(sessionId, finalReply);
          recordEvent({ type: 'message', data: finalReply });
          recordEvent({ type: 'turn_end', data: { turnId: turn2Id } });
          recordEvent({ type: 'agent_complete', data: null });

          await finalizeOrParkDurableRun({ registry, runId, handle: resumedHandle, sessionId, completed: true });
          registry.unregister(runId, resumedHandle);
          sessions.updateSession(sessionId, { status: 'idle', updatedAt: Date.now() });
        })();
        resumeInflight = running;
        return running;
      },
    } as unknown as TaskManager;

    registerAgentContinueRoute(
      { post: () => {} } as unknown as Router,
      registry,
      () => tasks,
      async (sid) => sessions.getMessages(sid),
      envResumeProbeFactory,
    );

    let actHandler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_channel, fn) => {
      actHandler = fn;
    });
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      passiveBridge,
      grantBridge,
      calendarGranted: async () => undefined,
      sleep: async () => undefined,
      findNotice: async (id) => {
        const messageId = `env-assist:${id}`;
        const row = db.prepare('SELECT session_id FROM messages WHERE id = ?').get(messageId) as { session_id: string } | undefined;
        if (!row) return undefined;
        return sessions.getMessages(row.session_id).find((m) => m.id === messageId)?.metadata?.envAssist;
      },
    });

    sessions.createSessionWithId(sessionId, {
      title: USER_PROMPT,
      modelConfig: { provider: 'openai', model: 'fixture' },
      workingDirectory: workspace,
      createdAt: t0,
      updatedAt: t0,
    });

    // 1. User sends "明天日历上有什么安排"
    const sendAt = Date.now();
    const userMessage: Message = {
      id: sourceId,
      role: 'user',
      content: USER_PROMPT,
      timestamp: sendAt,
    };
    sessions.addMessage(sessionId, userMessage);
    recordEvent({ type: 'message', data: userMessage });

    // 2. Assistant issues calendar list_events call
    await vi.advanceTimersByTimeAsync(2_000);
    const callAt = Date.now();
    recordEvent({ type: 'turn_start', data: { turnId: turn1Id } });
    const assistantCallMessage: Message = {
      id: assistantCallMsgId,
      role: 'assistant',
      content: '',
      timestamp: callAt,
      toolCalls: [{ id: toolCallId, name: 'calendar', arguments: TOMORROW_ARGS }],
      metadata: { correlation: { turnId: turn1Id } },
    };
    sessions.addMessage(sessionId, assistantCallMessage);
    recordEvent({ type: 'message', data: assistantCallMessage });

    // 3. Production ToolExecutionEngine + ToolExecutor runs calendar -> approve once -> TCC probe=0 -> parks
    await vi.advanceTimersByTimeAsync(1_000);
    const parkAt = Date.now();
    const initialHandle = await registry.startDurable({ runId, sessionId, workspace, cwd: workspace });

    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        permissionRequests.push({ tool: request.tool, details: request.details as Record<string, unknown> });
        return { approved: true, approvalSource: 'user' };
      },
    });
    executor.setAuditEnabled(false);

    const { ctx, engine } = makeEngine(executor.execute.bind(executor) as never);
    Object.assign(ctx, {
      workingDirectory: workspace,
      runId,
      sessionId,
      messages: sessions.getMessages(sessionId),
      onEvent: recordEvent,
    });

    await engine.executeToolsWithHooks([{ id: toolCallId, name: 'calendar', arguments: TOMORROW_ARGS }]);
    expect(ctx.control.isCancelled).toBe(true);
    await finalizeOrParkDurableRun({ registry, runId, handle: initialHandle, sessionId, completed: false, cancelled: true });

    // Verify SQLite rows for parked notice and durable run
    const noticeId = `${runId}|perm_calendars|calendar`;
    const noticeRow = db.prepare('SELECT id, session_id FROM messages WHERE id = ?').get(`env-assist:${noticeId}`) as { id: string; session_id: string } | undefined;
    const durableRow = db.prepare('SELECT run_id, session_id, status FROM durable_runs WHERE run_id = ?').get(runId) as { run_id: string; session_id: string; status: string } | undefined;
    expect(noticeRow).toEqual({ id: `env-assist:${noticeId}`, session_id: sessionId });
    expect(durableRow).toEqual({ run_id: runId, session_id: sessionId, status: 'waiting' });
    expect(await durableRepo.get(runId)).toMatchObject({
      runId,
      status: 'waiting',
      interruptCause: 'env_blocked',
      envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId },
    });

    // 4. Feed stream events recorded so far through applyConversationStreamEvent -> render Live parked view
    const streamState: ConversationStreamState = {
      currentTurnMessageId: null,
      committedAssistantMessageIds: new Set<string>(),
      lastDeltaSeqByTurn: new Map(),
      segmentRedirectByTurn: new Map(),
    };
    let appliedCount = 0;
    const feedLiveEvents = () => {
      const { addMessage, setMessages, updateMessage } = useSessionStore.getState();
      while (appliedCount < recordedEvents.length) {
        const entry = recordedEvents[appliedCount++];
        if (entry.event.sessionId) expect(entry.event.sessionId).toBe(sessionId);
        if (entry.event.type === 'env_assist_notice') {
          useEnvAssistStore.getState().report(entry.event.data);
        }
        applyConversationStreamEvent(entry.event, streamState, {
          getMessages: () => useSessionStore.getState().messages,
          addMessage,
          setMessages,
          updateMessage,
          queueUpdate: () => {},
          now: () => entry.at,
        });
      }
    };

    feedLiveEvents();
    const parkedLiveMessages = useSessionStore.getState().messages;
    expect(parkedLiveMessages.find(m => m.id === noticeRow?.id)?.timestamp).toBe(parkAt);
    expect(parkedLiveMessages.some(m => m.toolResults?.some(r => r.toolCallId === toolCallId && r.success))).toBe(false);
    const parkedLiveTurn = projectTurns(parkedLiveMessages, sessionId, false).turns[0];
    const parkedRender = render(<TurnCard turn={parkedLiveTurn} sessionId={sessionId} forceExpanded />);
    const parkedStepHeader = screen.getByTestId('tool-call-row-calendar').textContent ?? '';
    const parkedBodyText = parkedRender.container.textContent ?? '';
    expect(parkedStepHeader).toContain('等你允许日历');
    expect(parkedBodyText).not.toContain('已中断');
    cleanup();

    // 5. Hold 161 000 ms, then grant through production request_grant act handler -> waiter auto-resumes
    await vi.advanceTimersByTimeAsync(161_000);
    expect(resumes).toBe(0);
    expect(connectorCalls).toBe(1);
    const grantAt = Date.now();

    const actRes = await actHandler!({} as never, {
      action: 'act',
      payload: { noticeId, actionKind: 'request_grant', payload: { pane: 'calendars' } },
    });
    expect(actRes).toMatchObject({ data: { status: 'checked', outcome: { status: 'granted' } } });

    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(resumes).toBe(1), { timeout: 5_000 });
    await resumeInflight;
    expect(await durableRepo.get(runId)).toMatchObject({ runId, status: 'completed' });

    // 6. Live view after final reply
    feedLiveEvents();
    const completedLiveMessages = useSessionStore.getState().messages;
    const completedLiveTurn = projectTurns(completedLiveMessages, sessionId, false).turns[0];

    render(<TurnCard turn={completedLiveTurn} sessionId={sessionId} />);
    const liveFoldedBtn = screen.getByRole('button', { name: /用时/ });
    expect(liveFoldedBtn.getAttribute('aria-expanded')).toBe('false');
    const liveFoldedHeader = liveFoldedBtn.textContent ?? '';
    fireEvent.click(liveFoldedBtn);
    const liveStepHeader = screen.queryByTestId('tool-group-head-label')?.textContent
      ?? screen.queryByTestId('tool-call-row-calendar')?.textContent
      ?? '';
    const liveContainerText = document.body.textContent ?? '';
    cleanup();

    // 7. Reload view from SQLite SessionRepository
    const sqliteMessages = sessions.getMessages(sessionId);
    const hydratedReloadMessages = hydrateToolCallResults(sqliteMessages);
    useSessionStore.setState({ currentSessionId: sessionId, messages: hydratedReloadMessages });
    const reloadTurn = projectTurns(hydratedReloadMessages, sessionId, false).turns[0];

    render(<TurnCard turn={reloadTurn} sessionId={sessionId} />);
    const reloadFoldedBtn = screen.getByRole('button', { name: /用时/ });
    expect(reloadFoldedBtn.getAttribute('aria-expanded')).toBe('false');
    const reloadFoldedHeader = reloadFoldedBtn.textContent ?? '';
    fireEvent.click(reloadFoldedBtn);
    const reloadStepHeader = screen.queryByTestId('tool-group-head-label')?.textContent
      ?? screen.queryByTestId('tool-call-row-calendar')?.textContent
      ?? '';
    const reloadContainerText = document.body.textContent ?? '';

    const wallMs = finalAt - sendAt;
    const receipts = sqliteMessages.filter(m => m.role === 'tool'
      && m.toolResults?.some(r => r.toolCallId === toolCallId && r.success));
    expect(receipts).toHaveLength(1);
    const resumeAt = receipts[0].timestamp;
    const parkMs = resumeAt - parkAt;
    expect(resumeAt).toBeGreaterThanOrEqual(grantAt);
    expect(resumeAt).toBeLessThan(finalAt);
    const expectedActiveHeader = `用时 ${formatTurnDuration(wallMs - parkMs, 'zh')}`;
    const fullWallHeader = `用时 ${formatTurnDuration(wallMs, 'zh')}`;

    process.stdout.write(`CALENDAR_PARK_CHAIN ${JSON.stringify({
      sendAt,
      parkAt,
      grantAt,
      resumeAt,
      finalAt,
      wallMs,
      parkMs,
      expectedActiveHeader,
      fullWallHeader,
      parkedStepHeader,
      liveFoldedHeader,
      reloadFoldedHeader,
      liveStepHeader,
      reloadStepHeader,
      permissionRequests: permissionRequests.length,
      connectorCalls,
      noticeRowId: noticeRow?.id,
      durableRunRowId: durableRow?.run_id,
      recordedEventTypes: recordedEvents.map((e) => e.event.type),
    })}\n`);

    expect(parkMs).toBeGreaterThanOrEqual(161_000);
    expect(expectedActiveHeader).not.toBe(fullWallHeader);
    expect(permissionRequests).toHaveLength(1);
    expect(connectorCalls).toBe(2);

    expect(recordedEvents.filter(({ event }) => event.type === 'message'
      && event.data.id === receipts[0].id).map(({ event }) => event.sessionId)).toEqual([sessionId]);
    expect(completedLiveMessages.filter(m => m.id === receipts[0].id)).toHaveLength(1);
    expect(completedLiveMessages.find(m => m.id === noticeRow?.id)?.metadata?.envAssist).toMatchObject({
      phase: 'resolved', parkedToolCallId: toolCallId, runId, sessionId,
    });
    expect(sqliteMessages.find(m => m.id === finalMsgId)?.content).toBe(FINAL_REPLY);
    expect(reloadFoldedHeader).toBe(expectedActiveHeader);
    expect(reloadStepHeader).toBe('日历 · 查询了日程');
    expect(reloadContainerText).not.toContain('已中断');

    expect({
      liveFoldedHeader,
      liveStepHeader,
      liveHasInterruptedWord: liveContainerText.includes('已中断'),
    }).toEqual({
      liveFoldedHeader: expectedActiveHeader,
      liveStepHeader: '日历 · 查询了日程',
      liveHasInterruptedWord: false,
    });
  });
});
