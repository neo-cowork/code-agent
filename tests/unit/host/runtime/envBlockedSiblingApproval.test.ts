// @vitest-environment jsdom
// Evidence class: hermetic-protocol (SQLite durable kernel + production AgentOrchestrator /
// ToolExecutionEngine / OrchestratorPermissionIsland / calendar connector boundary /
// continueEnvBlockedRun; scripted model and fake EventKit connector only).
// N-FIX-ENV-BLOCKED-SIBLING-APPROVAL-NOT-WITHDRAWN:
// Two parallel calendar reads park on perm_calendars. The still-pending sibling approval
// is machine-withdrawn (not user-denied), the access card owns the wait, and continuation
// replays the confirmed read once while reissuing the interrupted read with its original args.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, PermissionRequest, Session, ToolCall } from '../../../../src/shared/contract';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const SESSION_ID = vi.hoisted(() => 'env-sibling-session');
const RUN_ID = vi.hoisted(() => 'env-sibling-run');
const SOURCE_ID = vi.hoisted(() => 'env-sibling-source');
const LIST_CALENDARS_CALL = vi.hoisted(() => 'call-list-calendars');
const LIST_EVENTS_CALL = vi.hoisted(() => 'call-list-events');
const LIST_EVENTS_REISSUED_CALL = vi.hoisted(() => 'call-list-events-resume');

const store = vi.hoisted(() => ({
  db: undefined as unknown,
  sessions: undefined as unknown,
  pendingApprovals: undefined as unknown,
  permissionDecisions: undefined as unknown,
  toolExecutionEvents: undefined as unknown,
  externalEvents: [] as AgentEvent[],
}));

const repo = () => store.sessions as import('../../../../src/host/services/core/repositories/SessionRepository').SessionRepository;
const databaseStub = vi.hoisted(() => () => {
  const repoOf = () => store.sessions as import('../../../../src/host/services/core/repositories/SessionRepository').SessionRepository;
  const known: Record<string, unknown> = {
    getDb: () => store.db,
    isReady: true,
    isDegradedMode: () => false,
    getPendingApprovalRepo: () => store.pendingApprovals,
    getMessageById: (sessionId: string, messageId: string) => repoOf().getMessageById(sessionId, messageId),
    addMessage: (id: string, message: Message) => repoOf().addMessage(id, message),
    getSession: (id: string) => repoOf().getSession(id),
    deleteSession: (id: string) => repoOf().deleteSession(id),
    getMessages: (id: string) => repoOf().getMessages(id),
    appendPermissionDecision: (input: unknown) => (store.permissionDecisions as { append: (value: unknown) => void }).append(input),
    appendToolExecutionBegin: (input: unknown) => (store.toolExecutionEvents as { appendBegin: (value: unknown) => void }).appendBegin(input),
    appendToolExecutionComplete: (input: unknown) => (store.toolExecutionEvents as { appendComplete: (value: unknown) => void }).appendComplete(input),
    getToolExecutionsBySession: (sessionId: string, limit?: number) => (store.toolExecutionEvents as { getBySession: (id: string, limit?: number) => unknown[] }).getBySession(sessionId, limit),
    listSessions: () => [],
    listMemories: () => [],
    getTodos: () => [],
    getSessionTasks: () => [],
  };
  return new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : () => undefined) });
});

vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../../src/host/services/infra/sessionManager', async () => {
  const { stampAssistantMessageCorrelation } = await import('../../../../src/host/session/assistantCorrelation');
  return {
    getSessionManager: () => ({
      getCurrentSessionId: () => SESSION_ID,
      getSession: async (id: string) => {
        const session = repo().getSession(id);
        return session ? { ...session, messages: repo().getMessages(id) } : null;
      },
      getMessages: async (id: string) => repo().getMessages(id),
      addMessageToSession: async (id: string, message: Message) => {
        stampAssistantMessageCorrelation(message);
        return repo().addMessage(id, message);
      },
      updateSession: async (id: string, updates: Partial<Session>) => repo().updateSession(id, updates),
      getSessionMetadata: () => undefined,
      getTodos: async () => [],
      saveTodos: async () => {},
    }),
  };
});
vi.mock('../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (_sessionId: string, event: AgentEvent) => { store.externalEvents.push(event); },
}));
vi.mock('../../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));
vi.mock('../../../../src/host/permissions/envAssist/settingsPane', () => ({
  canOpenEnvSettings: () => true,
  openEnvSettings: vi.fn(async () => true),
}));
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => null,
}));
vi.mock('../../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => null,
}));

import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../../src/host/services/core/database/schemaConversationBranch';
import { applyIndexes } from '../../../../src/host/services/core/database/indexes';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../../src/host/services/core/repositories/PendingApprovalRepository';
import { PermissionDecisionRepository } from '../../../../src/host/services/core/repositories/PermissionDecisionRepository';
import { ToolExecutionEventRepository } from '../../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import type { ConfigService } from '../../../../src/host/services/core/configService';
import { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import type { ModelMessage } from '../../../../src/host/model/types';
import type { TaskManager } from '../../../../src/host/task';
import { continueEnvBlockedRun } from '../../../../src/host/app/envBlockedContinuation';
import { getProtocolRegistry } from '../../../../src/host/tools/protocolRegistry';
import { calendarSchema } from '../../../../src/host/tools/modules/connectors/calendar.schema';
import { calendarModule } from '../../../../src/host/tools/modules/connectors/calendar';
import { CalendarFailure } from '../../../../src/host/connectors/native/calendar';
import { getConnectorRegistry } from '../../../../src/host/connectors';
import type { Connector } from '../../../../src/host/connectors/base';
import { createLogger } from '../../../../src/host/services/infra/logger';
import { applyPermissionQueueEvent } from '../../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { normalizePermissionRequest } from '../../../../src/renderer/components/PermissionDialog/normalizePermissionRequest';
import { describeApproval } from '../../../../src/renderer/components/PermissionDialog/describeApproval';
import { zh } from '../../../../src/renderer/i18n/zh';
import { en } from '../../../../src/renderer/i18n/en';
import { AgentEventSchema } from '../../../../src/shared/contract/agentEventSchemas';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import { getSessionWaitingDetail } from '../../../../src/renderer/utils/sessionNeedsInput';
import { getSessionStatusPresentation } from '../../../../src/renderer/utils/sessionPresentation';
import { OrchestratorPermissionIsland } from '../../../../src/host/agent/orchestratorPermissions';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../../src/host/permissions/modes';
import { executeEnvBlockedToolBatch, wasEnvBlockedSiblingWithdrawn } from '../../../../src/host/agent/runtime/envBlockedToolBatch';
import { attachEnvBlockedToolBatchOrigin } from '../../../../src/host/agent/runtime/envBlockedToolBatch';
import { withdrawEnvBlockedToolBatch } from '../../../../src/host/agent/runtime/envBlockedToolBatch';
import { resolveParkedCallApproval } from '../../../../src/host/permissions/parkedCallApproval';
import { bindToolGrantDatabase } from '../../../../src/host/permissions/toolGrantStore';
import { shutdownLSPManager, stopLSPWorkspaceIdleReaper } from '../../../../src/host/lsp';

const USER_TEXT = "Check today's schedule in Neo E2E 专属日历 and list events in start-time order.";
const CALENDAR_NAME = 'Neo E2E 专属日历';
const LIST_CALENDARS_ARGS = { action: 'list_calendars' } as const;
const LIST_EVENTS_ARGS = {
  action: 'list_events',
  calendar: CALENDAR_NAME,
  from_local: '2026-12-15 00:00',
  to_local: '2026-12-15 23:59',
} as const;
const EVENT = {
  calendar: CALENDAR_NAME,
  title: 'Start-time ordered design review',
  startAtMs: Date.parse('2026-12-15T10:00:00Z'),
  endAtMs: Date.parse('2026-12-15T11:00:00Z'),
};

function toolUseResponse(toolCalls: ToolCall[]) {
  return {
    type: 'tool_use',
    content: '',
    toolCalls,
    contentParts: toolCalls.map((toolCall) => ({ type: 'tool_call' as const, toolCallId: toolCall.id })),
    finishReason: 'tool_calls',
    usage: { inputTokens: 10, outputTokens: 1 },
  } as never;
}

function finalTextResponse(content: string) {
  return {
    type: 'text',
    content,
    contentParts: [{ type: 'text', text: content }],
    finishReason: 'stop',
    usage: { inputTokens: 10, outputTokens: 1 },
  } as never;
}

function permissionData(event: AgentEvent): PermissionRequest | undefined {
  return event.type === 'permission_request' ? event.data as PermissionRequest : undefined;
}

function modelToolIntent(messages: ModelMessage[], toolCallId: string): { name: string; arguments: Record<string, unknown> } | undefined {
  const toolCall = messages
    .flatMap((message) => message.toolCalls ?? [])
    .find((candidate) => candidate.id === toolCallId);
  if (!toolCall) return undefined;
  return { name: toolCall.name, arguments: JSON.parse(toolCall.arguments) as Record<string, unknown> };
}

function modelToolClosure(messages: ModelMessage[], toolCallId: string): ModelMessage | undefined {
  return messages.find((message) => message.role === 'tool' && message.toolCallId === toolCallId);
}

/** Feed host permission events through the production renderer queue reducer and real appStore actions. */
function deliverPermissionEvent(event: AgentEvent): void {
  if (event.type !== 'permission_request') return;
  const request = event.data as PermissionRequest;
  const eventSessionId = (event as AgentEvent & { sessionId?: string }).sessionId;
  applyPermissionQueueEvent({ type: 'permission_request', data: event.data, sessionId: eventSessionId ?? request.sessionId ?? SESSION_ID }, {
    clearForegroundPermissionRequestsForSession: (id) => useAppStore.getState().clearForegroundPermissionRequestsForSession(id),
    removePermissionRequestsForBackgroundRun: (identity) => useAppStore.getState().removePermissionRequestsForBackgroundRun(identity),
    debug: () => undefined,
    enqueuePermissionRequest: (...args) => useAppStore.getState().enqueuePermissionRequest(...args),
    getCurrentSessionId: () => SESSION_ID,
    hasPermissionRequest: (requestId) => {
      const state = useAppStore.getState();
      return state.pendingPermissionRequest?.id === requestId
        || Object.values(state.queuedPermissionRequests).some((queue) => queue.some((candidate) => candidate.id === requestId));
    },
    getPendingPermissionRequest: () => useAppStore.getState().pendingPermissionRequest,
    markSessionUnread: () => undefined,
    now: Date.now,
    setLastEventAt: () => undefined,
    setPendingPermissionRequest: (...args) => useAppStore.getState().setPendingPermissionRequest(...args),
    recordPermissionDecision: (...args) => useAppStore.getState().recordPermissionDecision(...args),
    dismissPermissionRequest: (requestId) => useAppStore.getState().dismissPermissionRequest(requestId),
  });
}

function rendererPermissionState() {
  const state = useAppStore.getState();
  return {
    pendingPermissionRequest: state.pendingPermissionRequest,
    pendingPermissionSessionId: state.pendingPermissionSessionId,
    queuedPermissionRequests: state.queuedPermissionRequests,
  };
}

describe('env-blocked parallel calendar batch withdraws the sibling approval', () => {
  let root: string;
  let workspace: string;
  let db: Database.Database;
  let runs: DurableRunRepository;
  let decisions: PermissionDecisionRepository;
  let orchestrator: AgentOrchestrator;
  let events: AgentEvent[];
  let granted: boolean;
  let connectorAttempts: Array<{ action: string; payload: Record<string, unknown>; granted: boolean }>;
  let inferenceCount: number;
  let inferenceInputs: ModelMessage[][];
  let resumeCount: number;
  let hadCalendarTool: boolean;
  let previousConnector: Connector | undefined;

  beforeEach(() => {
    resetPermissionModeManager();
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-sibling-')));
    workspace = path.join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    db = new Database(path.join(root, 'test.db'));
    const logger = createLogger('EnvBlockedSiblingFixture');
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    applyTelemetryTurnsMigrations(db, logger);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    applyIndexes(db);
    store.db = db;
    store.sessions = new SessionRepository(db);
    store.pendingApprovals = new PendingApprovalRepository(db);
    decisions = new PermissionDecisionRepository(db);
    store.permissionDecisions = decisions;
    store.toolExecutionEvents = new ToolExecutionEventRepository(db);
    bindToolGrantDatabase(db, true);
    store.externalEvents.length = 0;
    repo().createSession({
      id: SESSION_ID,
      title: 'Calendar schedule',
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      workingDirectory: workspace,
      createdAt: 1,
      updatedAt: 1,
      status: 'idle',
    } as Session);

    runs = new DurableRunRepository(db);
    runs.migrate();
    const registry = getApplicationRunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: runs,
      ownerId: 'env-sibling-host',
      processInstanceId: `env-sibling-proc-${process.pid}`,
      leaseDurationMs: 120_000,
    }));

    events = [];
    granted = false;
    connectorAttempts = [];
    inferenceCount = 0;
    inferenceInputs = [];
    resumeCount = 0;

    const protocol = getProtocolRegistry();
    hadCalendarTool = protocol.has('calendar');
    previousConnector = getConnectorRegistry().get('calendar');
    if (!hadCalendarTool) protocol.register(calendarSchema, async () => calendarModule);
    getConnectorRegistry().register({
      id: 'calendar',
      label: 'Calendar',
      capabilities: ['get_status', 'list_calendars', 'list_events'],
      getStatus: async () => ({ connected: granted, capabilities: ['list_calendars', 'list_events'] }),
      execute: async (action, payload) => {
        connectorAttempts.push({ action, payload: structuredClone(payload), granted });
        if (!granted) throw new CalendarFailure('not_authorized');
        if (action === 'list_calendars') return { data: [CALENDAR_NAME] };
        if (action === 'list_events') return { data: [EVENT] };
        return { data: null };
      },
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    settings.permissions.autoApprove = { read: false, write: false, execute: false, network: false };
    const config = {
      getSettings: () => settings,
      getApiKey: () => 'fixture-key',
      getServiceApiKey: () => '',
      isDevModeAutoApproveEnabled: () => false,
    } as unknown as ConfigService;
    orchestrator = new AgentOrchestrator({
      configService: config,
      runRegistry: registry,
      pendingApprovalRepo: store.pendingApprovals as PendingApprovalRepository,
      hasApprovalUi: () => true,
      getHomeDir: () => root,
      onEvent: (event) => {
        events.push(event);
        deliverPermissionEvent(event);
      },
    });
    orchestrator.setSessionId(SESSION_ID);
    orchestrator.setWorkingDirectory(workspace, { syncWorkspaceServices: false });

    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages) => {
      const inputSnapshot = structuredClone(messages) as ModelMessage[];
      inferenceInputs.push(inputSnapshot);
      inferenceCount += 1;
      if (inferenceCount === 1) {
        return toolUseResponse([
          { id: LIST_CALENDARS_CALL, name: 'calendar', arguments: { ...LIST_CALENDARS_ARGS } },
          { id: LIST_EVENTS_CALL, name: 'calendar', arguments: { ...LIST_EVENTS_ARGS } },
        ]);
      }
      if (inferenceCount === 2) {
        const recoveredSibling = modelToolIntent(inputSnapshot, LIST_EVENTS_CALL);
        if (!recoveredSibling) throw new Error('recovered sibling intent is missing from continuation inference input');
        expect(recoveredSibling.arguments).toEqual(LIST_EVENTS_ARGS);
        return toolUseResponse([
          { id: LIST_EVENTS_REISSUED_CALL, name: recoveredSibling.name, arguments: recoveredSibling.arguments },
        ]);
      }
      return finalTextResponse('Events are listed in start-time order.');
    });

    useAppStore.setState({
      resolvedPermissionRequests: {},
      queuedPermissionRequests: {},
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
    });
  });

  afterEach(async () => {
    await orchestrator.drainWorkspaceServices();
    await shutdownLSPManager('test-teardown');
    stopLSPWorkspaceIdleReaper();
    await orchestrator.drainPostTerminalWork();
    resetApplicationRunRegistryForTests();
    resetPermissionModeManager();
    getConnectorRegistry().unregister('calendar');
    if (previousConnector) getConnectorRegistry().register(previousConnector);
    if (!hadCalendarTool) getProtocolRegistry().unregister('calendar');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    bindToolGrantDatabase(null, true);
    db.close();
    rmSync(root, { recursive: true, force: true });
    store.db = undefined;
    store.sessions = undefined;
    store.pendingApprovals = undefined;
    store.permissionDecisions = undefined;
    store.toolExecutionEvents = undefined;
    useAppStore.setState({
      resolvedPermissionRequests: {},
      queuedPermissionRequests: {},
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
    });
  });

  it('production chain parks env_blocked, withdraws the pending sibling without a user denial, and continuation completes both read intents once', async () => {
    const registry = getApplicationRunRegistry();
    let runFailure: unknown;
    const runPromise = orchestrator.sendMessage(USER_TEXT, undefined, { mode: 'normal', disableAutoAgent: true, runId: RUN_ID }, undefined, SOURCE_ID).catch((error: unknown) => { runFailure = error; });
    let runSettled = false;
    void runPromise.finally(() => { runSettled = true; });

    try {
      await vi.waitFor(() => {
        if (runFailure) throw runFailure;
        const pending = orchestrator.getPendingPermissionRequests();
        expect(pending.some((request) => request.parentToolUseId === LIST_CALENDARS_CALL)).toBe(true);
        expect(pending.some((request) => request.parentToolUseId === LIST_EVENTS_CALL)).toBe(true);
      }, { timeout: 30_000 });
    } catch (error) {
      process.stdout.write(`ENV_SIBLING_WAIT_DEBUG ${JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
        runFailure: runFailure instanceof Error ? runFailure.message : runFailure ? String(runFailure) : null,
        inferenceCount,
        connectorAttempts,
        events: events.map((event) => ({ type: event.type, data: event.type === 'permission_request' ? { id: (event.data as PermissionRequest).id, parentToolUseId: (event.data as PermissionRequest).parentToolUseId, resolved: (event.data as PermissionRequest).resolved } : event.data })),
        pending: orchestrator.getPendingPermissionRequests().map((request) => ({ id: request.id, parentToolUseId: request.parentToolUseId, tool: request.tool })),
      })}\n`);
      throw error;
    }

    const initialPending = orchestrator.getPendingPermissionRequests();
    const firstRequest = initialPending.find((request) => request.parentToolUseId === LIST_CALENDARS_CALL);
    const siblingRequest = initialPending.find((request) => request.parentToolUseId === LIST_EVENTS_CALL);
    expect(firstRequest?.id).toBeTruthy();
    expect(siblingRequest?.id).toBeTruthy();
    expect(firstRequest?.details.action).toBe('list_calendars');
    expect(siblingRequest?.details.action).toBe('list_events');
    const confirmedScopes = firstRequest?.details.calendarBatchReadScopes;
    expect(confirmedScopes).toHaveLength(2);
    expect(confirmedScopes?.[0]).toEqual({ action: 'list_calendars' });
    expect(confirmedScopes?.[1]).toMatchObject({ action: 'list_events', calendar: CALENDAR_NAME, from_ms: expect.any(Number), to_ms: expect.any(Number) });
    expect(siblingRequest?.details.calendarBatchReadScopes).toEqual(confirmedScopes);
    const wirePermission = AgentEventSchema.parse({ type: 'permission_request', data: firstRequest });
    if (wirePermission.type !== 'permission_request') throw new Error(`unexpected event type: ${wirePermission.type}`);
    expect(wirePermission.data.details.calendarBatchReadScopes).toEqual(confirmedScopes);
    const firstCardConsequence = {
      zh: describeApproval(normalizePermissionRequest(firstRequest!), zh, 'zh').consequence ?? '',
      en: describeApproval(normalizePermissionRequest(firstRequest!), en, 'en').consequence ?? '',
    };
    expect(firstCardConsequence.zh).toContain('这次允许覆盖这些读取：');
    expect(firstCardConsequence.zh).toContain('你的日历列表');
    expect(firstCardConsequence.zh).toContain(CALENDAR_NAME);
    expect(firstCardConsequence.en).toContain('This approval covers these reads:');
    expect(firstCardConsequence.en).toContain('your list of calendars');
    expect(firstCardConsequence.en).toContain(CALENDAR_NAME);
    expect(getSessionWaitingDetail(SESSION_ID, { permissionState: rendererPermissionState() })).toEqual({ kind: 'permission' });
    expect(getSessionStatusPresentation({ hasNeedsInput: true, language: 'zh' }).kind).toBe('approval');

    const unrelatedPromise = orchestrator.requestInteractiveToolPermission({ type: 'file_write', tool: 'Write', sessionId: 'env-sibling-unrelated-session', parentToolUseId: 'unrelated-call', details: { path: 'unrelated.txt' } });

    expect(orchestrator.handlePermissionResponse(firstRequest!.id, 'allow')).toBe('delivered');
    // A real card click removes the answered card locally; the sibling must disappear only through the host resolved event.
    useAppStore.getState().dismissPermissionRequest(firstRequest!.id);
    await vi.waitFor(() => {
      if (runFailure) throw runFailure;
      expect(runSettled).toBe(true);
    }, { timeout: 5_000 });

    const siblingResolvedEvent = events.map(permissionData).find((request) => request?.id === siblingRequest!.id && request.resolved === true);
    expect(siblingResolvedEvent).toBeTruthy();
    expect(siblingResolvedEvent?.decision).toBeUndefined();
    expect(siblingResolvedEvent?.resolvedBy).toBeUndefined();
    expect(siblingResolvedEvent?.parentToolUseId).toBe(LIST_EVENTS_CALL);

    const parked = await runs.get(RUN_ID);
    expect(parked).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked', envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId: LIST_CALENDARS_CALL } });
    const envCard = events.find((event) => event.type === 'env_assist_notice')?.data as {
      class?: string; phase?: string; parkedToolCallId?: string; action?: { kind?: string };
    } | undefined;
    expect(envCard).toMatchObject({ class: 'perm_calendars', phase: 'needs_user', parkedToolCallId: LIST_CALENDARS_CALL });
    expect(envCard?.action?.kind).toBe('request_grant');

    expect(orchestrator.getPendingPermissionRequests().some((request) => request.id === siblingRequest!.id)).toBe(false);
    expect(orchestrator.getPendingPermissionRequests().some((request) => request.parentToolUseId === 'unrelated-call')).toBe(true);
    expect(getSessionWaitingDetail(SESSION_ID, { permissionState: rendererPermissionState() })).toBeUndefined();
    expect(getSessionStatusPresentation({ hasNeedsInput: false, sessionStatus: 'interrupted', language: 'zh' }).kind).not.toBe('approval');
    expect(useAppStore.getState().pendingPermissionRequest?.id).not.toBe(siblingRequest!.id);
    expect((useAppStore.getState().queuedPermissionRequests[SESSION_ID] ?? []).some((request) => request.id === siblingRequest!.id)).toBe(false);

    const initialDecisionRows = decisions.getBySession(SESSION_ID);
    const firstApprovalReceipt = initialDecisionRows.find((row) => row.historyOutcome === 'ask-approved' && row.reason === 'user');
    expect(firstApprovalReceipt).toBeTruthy();
    expect(initialDecisionRows.filter((row) => row.historyOutcome === 'ask-denied')).toHaveLength(0);
    const withdrawnMirror = db.prepare('SELECT id, status, feedback FROM pending_approvals WHERE id = ?').get(siblingRequest!.id) as { status?: string } | undefined;
    expect(withdrawnMirror).toBeUndefined();
    const firstMirror = db.prepare('SELECT id, status, feedback FROM pending_approvals WHERE id = ?').get(firstRequest!.id) as { status?: string } | undefined;
    expect(firstMirror).toMatchObject({ status: 'approved' });

    const unrelatedId = orchestrator.getPendingPermissionRequests().find((request) => request.parentToolUseId === 'unrelated-call')?.id;
    expect(unrelatedId).toBeTruthy();
    orchestrator.cancelInteractiveToolPermission(unrelatedId!);
    await expect(unrelatedPromise).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

    process.stdout.write(`ENV_SIBLING_PARK ${JSON.stringify({
      firstRequestId: firstRequest!.id,
      siblingRequestId: siblingRequest!.id,
      siblingResolved: { resolved: siblingResolvedEvent?.resolved, decision: siblingResolvedEvent?.decision ?? null, resolvedBy: siblingResolvedEvent?.resolvedBy ?? null, parentToolUseId: siblingResolvedEvent?.parentToolUseId },
      durable: { status: parked?.status, interruptCause: parked?.interruptCause, envBlocked: parked?.envBlocked },
      envCard: { class: envCard?.class, phase: envCard?.phase, actionKind: envCard?.action?.kind ?? null },
      sidebarPermissionWaitAfterWithdrawal: getSessionWaitingDetail(SESSION_ID, { permissionState: rendererPermissionState() }) ?? null,
      unrelatedStillLiveBeforeCleanup: Boolean(unrelatedId),
      firstApprovalReceipt: firstApprovalReceipt && { historyOutcome: firstApprovalReceipt.historyOutcome, finalOutcome: firstApprovalReceipt.finalOutcome, reason: firstApprovalReceipt.reason },
      confirmedScopes,
      firstCardConsequence,
      withdrawalDecisionRows: initialDecisionRows.filter((row) => row.historyOutcome === 'ask-denied').length,
      withdrawnMirror: withdrawnMirror ?? null,
    })}\n`);

    granted = true;
    const tasks = {
      resumeExistingDurableRun: async (_session: string, resumedRunId: string, history: Message[], options: Parameters<TaskManager['resumeExistingDurableRun']>[3], metadata: Message['metadata'], clientMessageId: string) => {
        resumeCount += 1;
        expect(resumedRunId).toBe(RUN_ID);
        const inferenceMessages = history.filter((message) => !message.isMeta && message.visibility !== 'rewound');
        orchestrator.setMessages(inferenceMessages);
        const source = inferenceMessages.find((message) => message.id === clientMessageId && message.role === 'user');
        expect(source?.content).toBe(USER_TEXT);
        await orchestrator.resumeExistingDurableRun(
          source!.content,
          source!.attachments,
          { ...options, mode: options?.mode ?? 'normal', runId: resumedRunId, resumeExistingDurableRun: true, disableAutoAgent: true },
          metadata,
          clientMessageId,
        );
      },
    } as unknown as TaskManager;

    let continuationFailure: unknown;
    let continuationSettled = false;
    const continuation = continueEnvBlockedRun({
      runId: RUN_ID,
      registry,
      tasks,
      getMessages: async () => repo().getMessages(SESSION_ID),
    }).then(
      () => { continuationSettled = true; },
      (error: unknown) => { continuationFailure = error; continuationSettled = true; },
    );
    const continuationProbeStartedAt = Date.now();
    let reissuedRequestDuringContinuation: PermissionRequest | undefined;
    while (!continuationSettled && !reissuedRequestDuringContinuation && Date.now() - continuationProbeStartedAt < 10_000) {
      reissuedRequestDuringContinuation = events.map(permissionData).find((request) => request?.parentToolUseId === LIST_EVENTS_REISSUED_CALL && request.resolved !== true);
      if (!continuationSettled && !reissuedRequestDuringContinuation) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    if (continuationFailure) throw continuationFailure;
    expect(reissuedRequestDuringContinuation).toBeUndefined();
    expect(continuationSettled).toBe(true);
    await continuation;
    expect(events.map(permissionData).filter((request) => request?.parentToolUseId === LIST_EVENTS_REISSUED_CALL)).toHaveLength(0);
    expect(orchestrator.getPendingPermissionRequests().some((request) => request.parentToolUseId === LIST_EVENTS_REISSUED_CALL)).toBe(false);
    expect(orchestrator.getPendingPermissionRequests().some((request) => request.parentToolUseId === LIST_CALENDARS_CALL)).toBe(false);

    expect(resumeCount).toBe(1);
    expect(inferenceInputs).toHaveLength(3);
    const resumedInferenceInput = inferenceInputs[1];
    const recoveredSiblingIntent = modelToolIntent(resumedInferenceInput, LIST_EVENTS_CALL);
    const recoveredFirstIntent = modelToolIntent(resumedInferenceInput, LIST_CALENDARS_CALL);
    expect(recoveredSiblingIntent).toMatchObject({ name: 'calendar', arguments: LIST_EVENTS_ARGS });
    expect(recoveredFirstIntent).toMatchObject({ name: 'calendar', arguments: LIST_CALENDARS_ARGS });
    const withdrawnClosure = modelToolClosure(resumedInferenceInput, LIST_EVENTS_CALL);
    expect(String(withdrawnClosure?.content ?? '')).toContain('cancelled before a result was recorded');
    const replayedFirstResult = modelToolClosure(resumedInferenceInput, LIST_CALENDARS_CALL);
    expect(String(replayedFirstResult?.content ?? '')).toContain(CALENDAR_NAME);
    const successfulActions = connectorAttempts.filter((attempt) => attempt.granted).map((attempt) => attempt.action).sort();
    expect(successfulActions).toEqual(['list_calendars', 'list_events']);
    expect(connectorAttempts.filter((attempt) => attempt.action === 'list_calendars')).toHaveLength(2);
    expect(connectorAttempts.filter((attempt) => attempt.action === 'list_events')).toHaveLength(1);
    const listEventsReissuedAttempt = connectorAttempts.find((attempt) => attempt.action === 'list_events');
    expect(listEventsReissuedAttempt?.payload).toMatchObject({ action: 'list_events', calendar: CALENDAR_NAME });
    expect(listEventsReissuedAttempt?.payload.from_ms).toBeTypeOf('number');
    expect(listEventsReissuedAttempt?.payload.to_ms).toBeTypeOf('number');

    const persistedToolResults = repo().getMessages(SESSION_ID).flatMap((message) => message.toolResults ?? []);
    const replayedFirst = persistedToolResults.find((result) => result.toolCallId === LIST_CALENDARS_CALL);
    const reissuedSibling = persistedToolResults.find((result) => result.toolCallId === LIST_EVENTS_REISSUED_CALL);
    expect(replayedFirst).toMatchObject({ success: true });
    expect(replayedFirst?.output).toContain(CALENDAR_NAME);
    expect(reissuedSibling).toMatchObject({ success: true });
    expect(reissuedSibling?.output).toContain(EVENT.title);

    const finalRows = decisions.getBySession(SESSION_ID);
    expect(finalRows.filter((row) => row.historyOutcome === 'ask-approved' && row.reason === 'user')).toHaveLength(1);
    expect(finalRows.some((row) => row.reason === 'parked_call_approval')).toBe(true);
    expect(finalRows.some((row) => row.reason === 'env_batch_carryover')).toBe(true);
    expect(finalRows.filter((row) => row.historyOutcome === 'ask-denied')).toHaveLength(0);
    expect(events.map(permissionData).filter((request) => request?.id === siblingRequest!.id && request.resolved !== true)).toHaveLength(1);
    expect(events.map(permissionData).filter((request) => request?.id === firstRequest!.id && request.resolved !== true)).toHaveLength(1);

    const completed = await runs.get(RUN_ID);
    expect(completed?.status).toBe('completed');
    const carryoverDecisionRow = finalRows.find((row) => row.reason === 'env_batch_carryover');

    process.stdout.write(`ENV_SIBLING_RESUME ${JSON.stringify({
      originalCalls: { listCalendars: LIST_CALENDARS_CALL, listEvents: LIST_EVENTS_CALL },
      reissuedCall: LIST_EVENTS_REISSUED_CALL,
      originalArgs: { listCalendars: LIST_CALENDARS_ARGS, listEvents: LIST_EVENTS_ARGS },
      reissuedArgs: listEventsReissuedAttempt?.payload,
      recoveredInferenceInput: {
        siblingSourceCall: LIST_EVENTS_CALL,
        siblingIntent: recoveredSiblingIntent,
        siblingClosure: { toolCallId: withdrawnClosure?.toolCallId ?? null, content: typeof withdrawnClosure?.content === 'string' ? withdrawnClosure.content : JSON.stringify(withdrawnClosure?.content ?? null) },
        firstSourceCall: LIST_CALENDARS_CALL,
        firstIntent: recoveredFirstIntent,
        firstReplayedResult: { toolCallId: replayedFirstResult?.toolCallId ?? null, content: typeof replayedFirstResult?.content === 'string' ? replayedFirstResult.content : JSON.stringify(replayedFirstResult?.content ?? null) },
      },
      requestIds: { first: firstRequest!.id, withdrawnSibling: siblingRequest!.id },
      reissuedApprovalRequestCount: events.map(permissionData).filter((request) => request?.parentToolUseId === LIST_EVENTS_REISSUED_CALL).length,
      userApprovalCount: finalRows.filter((row) => row.historyOutcome === 'ask-approved' && row.reason === 'user').length,
      carryoverDecision: carryoverDecisionRow && { historyOutcome: carryoverDecisionRow.historyOutcome, finalOutcome: carryoverDecisionRow.finalOutcome, reason: carryoverDecisionRow.reason },
      connectorAttempts,
      results: {
        replayedFirst: replayedFirst && { toolCallId: replayedFirst.toolCallId, success: replayedFirst.success, output: replayedFirst.output },
        reissuedSibling: reissuedSibling && { toolCallId: reissuedSibling.toolCallId, success: reissuedSibling.success, output: reissuedSibling.output },
      },
      successfulActions,
      resumeCount,
      runStatus: completed?.status,
      decisionRows: finalRows.map((row) => ({ historyOutcome: row.historyOutcome, finalOutcome: row.finalOutcome, reason: row.reason })),
      staleSiblingUnresolvedEvents: events.map(permissionData).filter((request) => request?.id === siblingRequest!.id && request.resolved !== true).length,
    })}\n`);
  }, 120_000);

  it('does not withdraw parked, background-lane, background-task, background-run, or untracked approval waiters', async () => {
    const scopeRunId = 'env-sibling-scope-run';
    const blockerCallId = 'scope-blocker-call';
    const siblingCallId = 'scope-sibling-call';
    const scopeSettings = () => {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.permissions.autoApprove = { read: false, write: false, execute: false, network: false };
      return settings;
    };
    const makeIsland = (events: AgentEvent[], extra: {
      backgroundTaskLane?: boolean;
      backgroundTask?: { id: string; title?: string };
    } = {}) => new OrchestratorPermissionIsland({
      getSettings: scopeSettings,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => { events.push(event); },
      injectedPendingApprovalRepo: store.pendingApprovals as PendingApprovalRepository,
      ...extra,
    });
    const taggedRequest = (sessionId: string, extra: Partial<Parameters<OrchestratorPermissionIsland['requestPermission']>[0]> = {}) => {
      const request: Parameters<OrchestratorPermissionIsland['requestPermission']>[0] = {
        type: 'mcp',
        tool: 'calendar',
        sessionId,
        parentToolUseId: siblingCallId,
        details: {},
        ...extra,
      };
      attachEnvBlockedToolBatchOrigin(request, { runId: scopeRunId, toolCallId: siblingCallId });
      return request;
    };

    await executeEnvBlockedToolBatch({
      runId: scopeRunId,
      toolCalls: [{ id: blockerCallId }, { id: siblingCallId }],
      execute: async () => {
        withdrawEnvBlockedToolBatch({ runId: scopeRunId, toolCallId: blockerCallId });

        const laneEvents: AgentEvent[] = [];
        const laneIsland = makeIsland(laneEvents, { backgroundTaskLane: true });
        const laneAsk = laneIsland.requestPermission(taggedRequest('env-scope-lane'));
        const laneId = laneEvents.map(permissionData).find((request) => request?.parentToolUseId === siblingCallId)?.id;
        expect(laneId).toBeTruthy();
        expect(laneIsland.listPendingRequests().some((request) => request.id === laneId)).toBe(true);
        laneIsland.cancelPendingRequest(laneId!);
        await expect(laneAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

        const taskEvents: AgentEvent[] = [];
        const taskIsland = makeIsland(taskEvents, { backgroundTask: { id: 'scope-background-task', title: 'scope task' } });
        const taskAsk = taskIsland.requestPermission(taggedRequest('env-scope-task'));
        const taskId = taskEvents.map(permissionData).find((request) => request?.parentToolUseId === siblingCallId)?.id;
        expect(taskId).toBeTruthy();
        expect(taskIsland.listPendingRequests().some((request) => request.id === taskId)).toBe(true);
        taskIsland.cancelPendingRequest(taskId!);
        await expect(taskAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

        const agentIdentityEvents: AgentEvent[] = [];
        const agentIdentityIsland = makeIsland(agentIdentityEvents);
        const agentIdentityAsk = agentIdentityIsland.requestPermission(taggedRequest('env-scope-agent-identity', {
          agentId: 'scope-background-agent',
          runId: scopeRunId,
        }));
        const agentIdentityId = agentIdentityEvents.map(permissionData).find((request) => request?.parentToolUseId === siblingCallId)?.id;
        expect(agentIdentityId).toBeTruthy();
        expect(agentIdentityIsland.listPendingRequests().some((request) => request.id === agentIdentityId)).toBe(true);
        agentIdentityIsland.cancelPendingRequest(agentIdentityId!);
        await expect(agentIdentityAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

        const foreignRunEvents: AgentEvent[] = [];
        const foreignRunIsland = makeIsland(foreignRunEvents);
        const foreignRunAsk = foreignRunIsland.requestPermission(taggedRequest('env-scope-foreign-run', {
          runId: 'scope-background-child-run',
        }));
        const foreignRunId = foreignRunEvents.map(permissionData).find((request) => request?.parentToolUseId === siblingCallId)?.id;
        expect(foreignRunId).toBeTruthy();
        expect(foreignRunIsland.listPendingRequests().some((request) => request.id === foreignRunId)).toBe(true);
        foreignRunIsland.cancelPendingRequest(foreignRunId!);
        await expect(foreignRunAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

        const parkedSessionId = 'env-scope-parked';
        getPermissionModeManager().markUnattendedSession(parkedSessionId);
        const parkedEvents: AgentEvent[] = [];
        const parkedIsland = makeIsland(parkedEvents);
        const parkedAsk = parkedIsland.requestPermission(taggedRequest(parkedSessionId));
        const parkedId = parkedEvents.map(permissionData).find((request) => request?.parentToolUseId === siblingCallId)?.id;
        expect(parkedId).toBeTruthy();
        expect(db.prepare("SELECT status FROM pending_approvals WHERE id = ?").get(parkedId)).toMatchObject({ status: 'pending' });
        parkedIsland.cancelPendingRequest(parkedId!);
        await expect(parkedAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

        const unrelatedEvents: AgentEvent[] = [];
        const unrelatedIsland = makeIsland(unrelatedEvents);
        const untaggedAsk = unrelatedIsland.requestPermission({
          type: 'mcp',
          tool: 'calendar',
          sessionId: 'env-scope-untracked',
          parentToolUseId: 'untracked-call',
          details: {},
        });
        const untaggedId = unrelatedEvents.map(permissionData).find((request) => request?.parentToolUseId === 'untracked-call')?.id;
        expect(untaggedId).toBeTruthy();
        expect(unrelatedIsland.listPendingRequests().some((request) => request.id === untaggedId)).toBe(true);
        unrelatedIsland.cancelPendingRequest(untaggedId!);
        await expect(untaggedAsk).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
        expect(wasEnvBlockedSiblingWithdrawn(scopeRunId, siblingCallId)).toBe(false);
      },
    });
  });

  it('keeps a degraded parked sibling answerable instead of withdrawing the inbox row', async () => {
    const conversionRunId = 'env-sibling-conversion-run';
    const blockerCallId = 'conversion-blocker-call';
    const siblingCallId = 'conversion-sibling-call';
    const conversionEvents: AgentEvent[] = [];
    let detached = false;
    const island = new OrchestratorPermissionIsland({
      getSettings: () => {
        const conversionSettings = structuredClone(DEFAULT_SETTINGS);
        conversionSettings.permissions.autoApprove = { read: false, write: false, execute: false, network: false };
        return conversionSettings;
      },
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      isDetachedRun: () => detached,
      onEvent: (event) => { conversionEvents.push(event); },
      injectedPendingApprovalRepo: store.pendingApprovals as PendingApprovalRepository,
    });

    vi.useFakeTimers();
    try {
      await executeEnvBlockedToolBatch({
        runId: conversionRunId,
        toolCalls: [{ id: blockerCallId }, { id: siblingCallId }],
        execute: async () => {
          const request: Parameters<OrchestratorPermissionIsland['requestPermission']>[0] = {
            type: 'mcp',
            tool: 'calendar',
            sessionId: SESSION_ID,
            parentToolUseId: siblingCallId,
            details: {},
          };
          attachEnvBlockedToolBatchOrigin(request, { runId: conversionRunId, toolCallId: siblingCallId });
          const ask = island.requestPermission(request);
          const requestId = conversionEvents.map(permissionData).find((candidate) => candidate?.parentToolUseId === siblingCallId)?.id;
          expect(requestId).toBeTruthy();
          expect(island.listPendingRequests().some((candidate) => candidate.id === requestId)).toBe(true);

          detached = true;
          await vi.advanceTimersByTimeAsync(15_000);
          expect(db.prepare("SELECT status FROM pending_approvals WHERE id = ?").get(requestId)).toMatchObject({ status: 'pending' });
          expect(island.listPendingRequests().some((candidate) => candidate.id === requestId)).toBe(true);

          withdrawEnvBlockedToolBatch({ runId: conversionRunId, toolCallId: blockerCallId });
          expect(island.listPendingRequests().some((candidate) => candidate.id === requestId)).toBe(true);
          expect(db.prepare("SELECT status FROM pending_approvals WHERE id = ?").get(requestId)).toMatchObject({ status: 'pending' });
          expect(wasEnvBlockedSiblingWithdrawn(conversionRunId, siblingCallId)).toBe(false);

          expect(island.handlePermissionResponse(requestId!, 'allow')).toBe('delivered');
          await expect(ask).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
          expect(db.prepare("SELECT status FROM pending_approvals WHERE id = ?").get(requestId)).toMatchObject({ status: 'approved' });
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('covers a sibling approval that registers only after the blocker won the batch race', async () => {
    const raceEvents: AgentEvent[] = [];
    const island = new OrchestratorPermissionIsland({
      getSettings: () => {
        const raceSettings = structuredClone(DEFAULT_SETTINGS);
        raceSettings.permissions.autoApprove = { read: false, write: false, execute: false, network: false };
        return raceSettings;
      },
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => { raceEvents.push(event); },
      injectedPendingApprovalRepo: store.pendingApprovals as PendingApprovalRepository,
    });
    const raceRunId = 'env-sibling-race-run';
    const blockerCallId = 'race-blocker-call';
    const siblingCallId = 'race-sibling-call';
    const outcome = await executeEnvBlockedToolBatch({
      runId: raceRunId,
      toolCalls: [
        { id: blockerCallId, name: 'calendar', arguments: { ...LIST_CALENDARS_ARGS } },
        { id: siblingCallId, name: 'calendar', arguments: { ...LIST_EVENTS_ARGS } },
      ],
      execute: async () => {
        withdrawEnvBlockedToolBatch({
          runId: raceRunId,
          toolCallId: blockerCallId,
          carryover: { approved: true, toolName: 'calendar', blockerClass: 'perm_calendars', blockerArgs: LIST_CALENDARS_ARGS },
        });
        const request: Parameters<OrchestratorPermissionIsland['requestPermission']>[0] = {
          type: 'mcp',
          tool: 'calendar',
          sessionId: SESSION_ID,
          parentToolUseId: siblingCallId,
          details: { grantEligible: true },
        };
        attachEnvBlockedToolBatchOrigin(request, {
          runId: raceRunId, toolCallId: siblingCallId, approvalArgs: LIST_EVENTS_ARGS,
        });
        const ask = island.requestPermission(request);
        const requestId = raceEvents.map(permissionData).find((candidate) => candidate?.parentToolUseId === siblingCallId)?.id;
        expect(requestId).toBeTruthy();
        expect(wasEnvBlockedSiblingWithdrawn(raceRunId, siblingCallId)).toBe(true);
        return { ask: await ask, requestId };
      },
    });
    expect(outcome.ask).toMatchObject({ approved: false, denialSource: 'cancelled' });
    const raceRequests = raceEvents.map(permissionData).filter((candidate) => candidate?.id === outcome.requestId);
    expect(raceRequests[0]?.resolved).not.toBe(true);
    expect(raceRequests.at(-1)).toMatchObject({ resolved: true });
    expect(raceRequests.at(-1)?.decision).toBeUndefined();
    expect(db.prepare('SELECT id FROM pending_approvals WHERE id = ?').get(outcome.requestId)).toBeUndefined();
    const raceCarryover = resolveParkedCallApproval({
      toolName: 'calendar', params: LIST_EVENTS_ARGS, sessionId: SESSION_ID, runId: raceRunId, blockedByOtherGate: false,
    });
    expect(raceCarryover).toMatchObject({ ledgerReason: 'env_batch_carryover', traceRule: 'env_batch_carryover' });
    process.stdout.write(`ENV_SIBLING_RACE ${JSON.stringify({
      requestId: outcome.requestId,
      eventSequence: raceRequests.map((request) => ({ resolved: request?.resolved === true, decision: request?.decision ?? null })),
      denialSource: outcome.ask.denialSource,
      carryoverRule: raceCarryover?.traceRule ?? null,
      mirrorRows: db.prepare('SELECT COUNT(*) AS count FROM pending_approvals WHERE id = ?').get(outcome.requestId),
    })}\n`);
  });

  it('refuses carryover when the pending read is outside the confirmed calendar scope', async () => {
    const scopeEvents: AgentEvent[] = [];
    const island = new OrchestratorPermissionIsland({
      getSettings: () => {
        const scopeSettings = structuredClone(DEFAULT_SETTINGS);
        scopeSettings.permissions.autoApprove = { read: false, write: false, execute: false, network: false };
        return scopeSettings;
      },
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event) => { scopeEvents.push(event); },
      injectedPendingApprovalRepo: store.pendingApprovals as PendingApprovalRepository,
    });
    const negativeSessionId = 'env-sibling-scope-negative-session';
    const scopeRunId = 'env-sibling-scope-negative-run';
    const blockerCallId = 'scope-blocker-call';
    const siblingCallId = 'scope-sibling-call';
    const outsideScopeArgs = {
      ...LIST_EVENTS_ARGS,
      calendar: 'Neo E2E 其他日历',
      from_local: '2026-12-16 00:00',
      to_local: '2026-12-16 23:59',
    };
    const outcome = await executeEnvBlockedToolBatch({
      runId: scopeRunId,
      toolCalls: [
        { id: blockerCallId, name: 'calendar', arguments: { ...LIST_CALENDARS_ARGS } },
        { id: siblingCallId, name: 'calendar', arguments: { ...LIST_EVENTS_ARGS } },
      ],
      execute: async () => {
        const request: Parameters<OrchestratorPermissionIsland['requestPermission']>[0] = {
          type: 'mcp',
          tool: 'calendar',
          sessionId: negativeSessionId,
          parentToolUseId: siblingCallId,
          details: { ...outsideScopeArgs, grantEligible: true },
        };
        attachEnvBlockedToolBatchOrigin(request, {
          runId: scopeRunId, toolCallId: siblingCallId, approvalArgs: outsideScopeArgs,
        });
        const ask = island.requestPermission(request);
        const requestId = scopeEvents.map(permissionData).find((candidate) => candidate?.parentToolUseId === siblingCallId)?.id;
        expect(requestId).toBeTruthy();
        withdrawEnvBlockedToolBatch({
          runId: scopeRunId,
          toolCallId: blockerCallId,
          carryover: { approved: true, toolName: 'calendar', blockerClass: 'perm_calendars', blockerArgs: LIST_CALENDARS_ARGS },
        });
        return { ask: await ask, requestId };
      },
    });
    expect(outcome.ask).toMatchObject({ approved: false, denialSource: 'cancelled' });
    const outsideResolution = resolveParkedCallApproval({
      toolName: 'calendar', params: outsideScopeArgs, sessionId: negativeSessionId, runId: scopeRunId, blockedByOtherGate: false,
    });
    const confirmedScopeResolution = resolveParkedCallApproval({
      toolName: 'calendar', params: LIST_EVENTS_ARGS, sessionId: negativeSessionId, runId: scopeRunId, blockedByOtherGate: false,
    });
    expect(outsideResolution).toBeNull();
    expect(confirmedScopeResolution).toBeNull();

    // Resume the same out-of-scope read through the real ToolExecutor/calendar module after
    // the native permission has been fixed. It must ask again before any connector call;
    // only the explicit second Allow may execute the read.
    granted = true;
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: (request) => island.requestPermission(request),
    });
    executor.setAuditEnabled(false);
    const reissuedCallId = 'scope-sibling-reissued';
    const connectorCallsBeforeResume = connectorAttempts.length;
    const resumedExecution = executor.execute('calendar', { ...outsideScopeArgs }, {
      sessionId: negativeSessionId,
      runId: scopeRunId,
      currentToolCallId: reissuedCallId,
    });
    let reapprovalRequest: PermissionRequest | undefined;
    await vi.waitFor(() => {
      reapprovalRequest = scopeEvents.map(permissionData).find((candidate) => candidate?.parentToolUseId === reissuedCallId && candidate?.resolved !== true);
      expect(reapprovalRequest?.id).toBeTruthy();
    }, { timeout: 10_000, interval: 25 });
    const connectorCallsBeforeExplicitReapproval = connectorAttempts.length - connectorCallsBeforeResume;
    expect(connectorCallsBeforeExplicitReapproval).toBe(0);

    expect(island.handlePermissionResponse(reapprovalRequest!.id, 'allow')).toBe('delivered');
    const resumedResult = await resumedExecution;
    expect(resumedResult).toMatchObject({ success: true });
    const outsideConnectorCalls = connectorAttempts.filter((attempt) => attempt.action === 'list_events' && attempt.payload.calendar === outsideScopeArgs.calendar);
    expect(outsideConnectorCalls).toHaveLength(1);
    expect(outsideConnectorCalls[0]?.payload).toMatchObject({
      action: 'list_events',
      calendar: outsideScopeArgs.calendar,
      from_ms: expect.any(Number),
      to_ms: expect.any(Number),
    });

    const scopeRequest = scopeEvents.map(permissionData).find((candidate) => candidate?.id === outcome.requestId);
    const decisionRows = decisions.getBySession(negativeSessionId).map((row) => ({
      historyOutcome: row.historyOutcome,
      finalOutcome: row.finalOutcome,
      reason: row.reason,
    }));
    process.stdout.write(`ENV_SIBLING_SCOPE_NEGATIVE ${JSON.stringify({
      confirmedScopes: scopeRequest?.details.calendarBatchReadScopes ?? null,
      pendingReadArgs: outsideScopeArgs,
      outsideResolution: outsideResolution ?? null,
      confirmedScopeResolution: confirmedScopeResolution ?? null,
      denialSource: outcome.ask.denialSource,
      reissuedCallId,
      reapprovalRequestId: reapprovalRequest!.id,
      connectorCallsBeforeExplicitReapproval,
      connectorAttempts,
      decisionRows,
      resumedResult: { success: resumedResult.success, output: resumedResult.output },
    })}\n`);
  });
});
