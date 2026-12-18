// Evidence class: hermetic-protocol (SQLite durable kernel + production ToolExecutionEngine /
// ToolExecutor / ProtocolToolResolver / calendarModule / finalizeOrParkDurableRun /
// registerAgentContinueRoute -> continueEnvBlockedRun; fake Calendar connector & TCC probe).
// N-FIX-FIX-RESUMED-TURN-HEADER-SAYS-INTERRUPTED-FU1-REST2:
// After the user approves Neo's in-app "Read calendar" card once and the run parks on
// perm_calendars, granting macOS Calendar access auto-resumes via continueEnvBlockedRun and
// executes the parked calendar call on replay without asking for approval a second time.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { Router } from 'express';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import type { PermissionDecisionInput } from '../../../../src/host/services/core/repositories/PermissionDecisionRepository';
import type { TaskManager } from '../../../../src/host/task';
import type { ToolSchema } from '../../../../src/host/protocol/tools';

const store = vi.hoisted(() => ({
  messages: [] as Message[],
  events: [] as AgentEvent[],
  db: {} as Record<string, unknown>,
}));
vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => store.db }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [
      ...((store.db.getMessages as ((id: string) => Message[]) | undefined)?.(sessionId) ?? []),
      ...store.messages.map((m) => structuredClone(m)),
    ],
    addMessageToSession: async (_s: string, m: Message) => {
      const i = store.messages.findIndex((x) => x.id === m.id);
      if (i >= 0) store.messages[i] = m; else store.messages.push(m);
    },
  }),
}));
vi.mock('../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (_sessionId: string, event: AgentEvent) => { store.events.push(event); },
}));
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
import { applySessionsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../../src/host/services/core/database/indexes';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutionEventRepository } from '../../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { getApplicationRunRegistry } from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { finalizeOrParkDurableRun } from '../../../../src/host/agent/orchestrator/durableRunTerminal';
import { clearParkedCallApprovals, recordParkedCallApproval, resolveParkedCallApproval } from '../../../../src/host/permissions/parkedCallApproval';
import { bindToolGrantDatabase } from '../../../../src/host/permissions/toolGrantStore';
import { getProtocolRegistry } from '../../../../src/host/tools/protocolRegistry';
import { setToolLedgerSink } from '../../../../src/host/tools/toolLedgerSink';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { resetToolResolver } from '../../../../src/host/tools/dispatch/toolResolver';
import { calendarSchema } from '../../../../src/host/tools/modules/connectors/calendar.schema';
import { calendarModule } from '../../../../src/host/tools/modules/connectors/calendar';
import { CalendarFailure } from '../../../../src/host/connectors/native/calendar';
import { getConnectorRegistry } from '../../../../src/host/connectors';
import { registerAgentContinueRoute } from '../../../../src/web/routes/registerAgentContinueRoute';
import { continueParkedDurableRun } from '../../../../src/host/app/durableRunContinuation';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../src/host/runtime/envResumeWaiter';
import { ENV_RESUME_POLL_INTERVAL_MS, PARKED_CALL_APPROVAL_TTL_MS } from '../../../../src/shared/constants/envResume';
import { registerEnvAssistHandlers } from '../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../src/host/platform';
import type { PassiveBridge, PromptingBridge } from '../../../../src/host/permissions/envAssist/probes/types';
import { createLogger } from '../../../../src/host/services/infra/logger';
import { makeEngine } from './envResumeContext';

const TOMORROW_ARGS = {
  action: 'list_events',
  from_local: '2026-12-15 00:00',
  to_local: '2026-12-15 23:59',
};
const PREAPPROVED_ARGS = {
  action: 'list_calendars',
};
const DIFFERENT_ARGS = {
  action: 'list_events',
  from_local: '2026-12-16 00:00',
  to_local: '2026-12-16 23:59',
};
const TOMORROW_EVENT = {
  calendar: 'Work',
  title: 'Tomorrow design review',
  startAtMs: Date.parse('2026-12-15T10:00:00Z'),
  endAtMs: Date.parse('2026-12-15T11:00:00Z'),
};

interface CalendarAskSetupOptions {
  /** 'real' exercises production calendarSchema + calendarModule (in-tool canUseTool gate).
   *  'outerGate' exercises a calendar tool schema with requiresPermission: true (outer ToolExecutor gate). */
  mode?: 'real' | 'outerGate';
  /** Override initial tool call arguments. */
  initialArgs?: Record<string, unknown>;
  /** Auto-allow the initial call without user approval (skill pre-approval or machine approvalSource). */
  autoAllow?: 'preApproved' | 'autoSource';
  /** Optional follow-up calendar call executed inside the resumed model turn. */
  followUpArgs?: Record<string, unknown>;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  registerEnvResumeContinuer(null);
  clearEnvResumeWaiter('cal-ask-run');
  clearParkedCallApprovals('cal-ask-run');
  bindToolGrantDatabase(null, true);
  resetToolResolver();
  vi.useRealTimers();
  vi.restoreAllMocks();
  store.messages.length = 0;
  store.events.length = 0;
  store.db = {};
});

async function setupCalendarAsk(opts: CalendarAskSetupOptions = {}) {
  const mode = opts.mode ?? 'real';
  const initialArgs = opts.initialArgs ?? TOMORROW_ARGS;
  const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-cal-ask-')));
  const db = new Database(':memory:');
  const logger = createLogger('EnvResumeCalendarAskFixture');
  applySchema(db, logger);
  applySessionsMigrations(db, logger);
  applyIndexes(db);
  bindToolGrantDatabase(db, true);

  const sessions = new SessionRepository(db);
  const events = new ToolExecutionEventRepository(db);
  const repository = new DurableRunRepository(db);
  repository.migrate();
  const registry = getApplicationRunRegistry();
  registry.clear();
  registry.configureDurableKernel(new DurableRunKernel({
    stores: repository,
    ownerId: 'cal-ask-host',
    processInstanceId: `cal-ask-proc-${process.pid}`,
    leaseDurationMs: 120_000,
  }));

  const sessionId = 'cal-ask-session';
  const runId = 'cal-ask-run';
  const sourceId = 'cal-ask-source';
  const toolCallId = 'cal-ask-call-1';

  let granted = false;
  let connectorCalls = 0;
  let resumes = 0;
  const permissionRequests: Array<{ tool: string; details: Record<string, unknown> }> = [];
  const decisions: PermissionDecisionInput[] = [];
  let resumedHistory: Message[] = [];
  let followUpResult: { success: boolean; output?: unknown; error?: string } | undefined;

  const protocol = getProtocolRegistry();
  const hadCalendarTool = protocol.has('calendar');
  const prevConnector = getConnectorRegistry().get('calendar');

  if (mode === 'real') {
    if (!hadCalendarTool) {
      protocol.register(calendarSchema, async () => calendarModule);
    }
    getConnectorRegistry().register({
      id: 'calendar',
      label: 'Calendar',
      capabilities: ['get_status', 'list_calendars', 'list_events'],
      getStatus: async () => ({ connected: granted, capabilities: ['list_events'] }),
      execute: async (action) => {
        connectorCalls++;
        if (!granted) throw new CalendarFailure('not_authorized');
        if (action === 'list_calendars') return { data: ['Work'] };
        return { data: [TOMORROW_EVENT] };
      },
    });
  } else {
    if (hadCalendarTool) protocol.unregister('calendar');
    const outerSchema: ToolSchema = {
      ...calendarSchema,
      permissionLevel: 'network',
      readOnly: true,
      requiresPermission: true,
    };
    protocol.register(outerSchema, async () => ({
      schema: outerSchema,
      createHandler: () => ({
        schema: outerSchema,
        execute: async () => {
          connectorCalls++;
          if (!granted) return { ok: false, error: 'Calendar not authorized', code: 'not_authorized' };
          return { ok: true, output: `Events: ${TOMORROW_EVENT.title}` };
        },
      }),
    }));
  }

  cleanups.push(() => {
    registry.clear();
    db.close();
    if (mode === 'real') {
      getConnectorRegistry().unregister('calendar');
      if (prevConnector) getConnectorRegistry().register(prevConnector);
      if (!hadCalendarTool) protocol.unregister('calendar');
    } else {
      protocol.unregister('calendar');
      if (hadCalendarTool) protocol.register(calendarSchema, async () => calendarModule);
    }
    rmSync(workspace, { recursive: true, force: true });
  });

  setToolLedgerSink({
    appendToolExecutionBegin: (input) => events.appendBegin(input),
    appendToolExecutionComplete: (input) => events.appendComplete(input),
    appendPermissionDecision: (input) => { decisions.push(input); },
  });

  const messages = () => sessions.getMessages(sessionId);
  const makeExecutor = (allowOnceSource: 'user' | 'auto-approve-level' = 'user') => {
    const instance = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        permissionRequests.push({ tool: request.tool, details: request.details as Record<string, unknown> });
        return { approved: true, approvalSource: allowOnceSource };
      },
    });
    instance.setAuditEnabled(false);
    return instance;
  };

  let resumeInflight: Promise<unknown> = Promise.resolve();
  const tasks = {
    getSessionState: () => ({ status: 'idle' }),
    resumeExistingDurableRun: async (_session: string, resumedId: string, history: Message[]) => {
      resumes++;
      resumedHistory = history;
      if (resumedId !== runId) throw new Error('run identity changed');
      sessions.updateSession(sessionId, { status: 'running' });
      const handle = registry.adoptRecoveredRun({ runId, sessionId, workspace, cwd: workspace });
      if (opts.followUpArgs) {
        followUpResult = await makeExecutor('user').execute('calendar', opts.followUpArgs, {
          runId,
          sessionId,
          sourceMessageId: sourceId,
          currentToolCallId: 'cal-ask-call-2',
        });
      }
      await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: true });
      registry.unregister(runId, handle);
      sessions.updateSession(sessionId, { status: 'idle' });
    },
  } as unknown as TaskManager;
  const rawResume = tasks.resumeExistingDurableRun.bind(tasks);
  (tasks as { resumeExistingDurableRun: typeof rawResume }).resumeExistingDurableRun = (...args) => {
    const running = rawResume(...args);
    resumeInflight = running.catch(() => undefined);
    return running;
  };

  store.db = {
    getDb: () => db,
    getSession: (id: string) => sessions.getSession(id),
    getMessages: () => messages(),
    getToolExecutionsBySession: (id: string) => events.getBySession(id),
    addMessage: (id: string, message: Message) => sessions.addMessage(id, message),
    appendToolExecutionComplete: (input: Parameters<typeof events.appendComplete>[0]) => events.appendComplete(input),
  };

  // Production continuation route: registerAgentContinueRoute -> continueParkedDurableRun -> continueEnvBlockedRun
  // (continueEnvBlockedRun creates ToolExecutor with requestPermission: async () => false on replay).
  registerAgentContinueRoute(
    { post: () => {} } as unknown as Router,
    registry,
    () => tasks,
    async () => messages(),
    () => async () => (granted ? 'green' : 'red'),
  );

  sessions.createSessionWithId(sessionId, {
    title: 'Calendar tomorrow',
    modelConfig: { provider: 'openai', model: 'fixture' },
    workingDirectory: workspace,
  });
  sessions.addMessage(sessionId, {
    id: sourceId,
    role: 'user',
    content: 'What is on my calendar tomorrow?',
    timestamp: 1,
  });
  sessions.addMessage(sessionId, {
    id: 'cal-ask-assistant-1',
    role: 'assistant',
    content: '',
    timestamp: 2,
    toolCalls: [{ id: toolCallId, name: 'calendar', arguments: initialArgs }],
  });

  const handle = await registry.startDurable({ runId, sessionId, workspace, cwd: workspace });
  const initialExecutor = makeExecutor(opts.autoAllow === 'autoSource' ? 'auto-approve-level' : 'user');
  const { ctx, engine } = makeEngine(initialExecutor.execute.bind(initialExecutor) as never);
  Object.assign(ctx, { workingDirectory: workspace, runId, sessionId, messages: messages() });
  if (opts.autoAllow === 'preApproved') ctx.control.preApprovedTools.add('calendar');
  const emitted: AgentEvent[] = [];
  Object.assign(ctx, { onEvent: (event: AgentEvent) => { emitted.push(event); } });

  await engine.executeToolsWithHooks([{ id: toolCallId, name: 'calendar', arguments: initialArgs }]);
  expect(ctx.control.isCancelled).toBe(true);
  await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: false, cancelled: true });

  expect(await repository.get(runId)).toMatchObject({
    status: 'waiting',
    interruptCause: 'env_blocked',
    envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId },
  });

  return {
    runId,
    sessionId,
    toolCallId,
    repository,
    messages,
    emitted,
    permissionRequests,
    decisions,
    connectorCalls: () => connectorCalls,
    resumes: () => resumes,
    resumedHistory: () => resumedHistory,
    followUpResult: () => followUpResult,
    setGranted: (next: boolean) => { granted = next; },
    awaitResumed: async () => {
      await vi.waitFor(() => expect(resumes).toBe(1), { timeout: 5_000 });
      await resumeInflight;
    },
    grantAndResume: async (advanceBeforeGrantMs = 0) => {
      if (advanceBeforeGrantMs > 0) await vi.advanceTimersByTimeAsync(advanceBeforeGrantMs);
      granted = true;
      if (advanceBeforeGrantMs > 0) {
        // After the waiter polling window expires, resume enters through the same production continueParkedDurableRun -> continueEnvBlockedRun path.
        await continueParkedDurableRun({
          sessionId,
          expectedRunId: runId,
          runRegistry: registry,
          taskManager: tasks,
          getMessages: async () => messages(),
        });
      } else {
        await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
        await vi.waitFor(() => expect(resumes).toBe(1), { timeout: 5_000 });
      }
      await resumeInflight;
    },
    replayedToolResult: () => messages()
      .flatMap((m) => m.toolResults ?? [])
      .find((r) => r.toolCallId === toolCallId),
  };
}

describe('calendar perm_calendars park reuses the user approval once on continueEnvBlockedRun replay', () => {
  it('main case (production calendar tool): approve once -> park -> grant -> replay succeeds with 1 total permission request and no mail reuse notice', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real' });
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.permissionRequests[0].tool).toBe('calendar');
    expect(f.connectorCalls()).toBe(1);

    // Hold the probe red across several poll ticks before granting; auto-resume fires ~1s after grant.
    await vi.advanceTimersByTimeAsync(3 * ENV_RESUME_POLL_INTERVAL_MS);
    expect(f.resumes()).toBe(0);
    await f.grantAndResume();

    const replayed = f.replayedToolResult();
    process.stdout.write(`CALENDAR_ASK_MAIN ${JSON.stringify({
      permissionRequestCount: f.permissionRequests.length,
      connectorCalls: f.connectorCalls(),
      resumes: f.resumes(),
      replayedToolResult: { toolCallId: replayed?.toolCallId, success: replayed?.success, output: replayed?.output },
      calendarDecisions: f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason),
    })}\n`);
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.connectorCalls()).toBe(2);
    expect(f.resumes()).toBe(1);
    expect(replayed).toMatchObject({ toolCallId: f.toolCallId, success: true });
    expect(replayed?.output).toContain(TOMORROW_EVENT.title);
    expect(f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason)).toContain('parked_call_approval');
    expect(store.events.some((e) => e.type === 'env_assist_notice' && (e.data as { sentenceKey?: string }).sentenceKey === 'env.reused.mail')).toBe(false);
    expect(store.messages.some((m) => m.id.includes('|parked_reuse|'))).toBe(false);
  });

  it('delayed grant after 157s (> 120s waiter window, within 600s TTL): production grant handler re-arms auto-resume ~1s later with 1 total approval', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real' });
    const parkedAt = Date.now();
    const card = f.emitted.find((e) => e.type === 'env_assist_notice')?.data as { id: string } | undefined;
    expect(card?.id).toBeTruthy();
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.connectorCalls()).toBe(1);

    // Hold the probe red for 157 seconds (past the 120s ENV_RESUME_TIMEOUT_MS window, inside the 600s credential TTL).
    await vi.advanceTimersByTimeAsync(157_000);
    expect(f.resumes()).toBe(0);
    expect(f.connectorCalls()).toBe(1);

    const tcc = { status: 0 as 0 | 2 | 3 };
    const noAppleEvents = async (): Promise<never> => { throw new Error('calendar must not touch Apple events'); };
    const passive: PassiveBridge = {
      AXIsProcessTrusted: async () => false,
      CGPreflightScreenCaptureAccess: async () => false,
      IOHIDCheckAccess: async () => 1,
      AEDeterminePermissionToAutomateTarget: noAppleEvents,
      EKAuthorizationStatusForEvents: async () => tcc.status,
    };
    const grant: PromptingBridge = {
      requestAccessibility: async () => undefined,
      CGRequestScreenCaptureAccess: async () => undefined,
      IOHIDRequestAccess: async () => undefined,
      AEDeterminePermissionToAutomateTarget: noAppleEvents,
      requestFullAccessToEvents: async () => {
        tcc.status = 3;
        f.setGranted(true);
      },
    };
    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      passiveBridge: passive,
      grantBridge: grant,
      calendarGranted: async () => undefined,
      sleep: async () => undefined,
      findNotice: async (id) => store.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
    });

    const actRes = await handler!({} as never, {
      action: 'act',
      payload: { noticeId: card!.id, actionKind: 'request_grant', payload: { pane: 'calendars' } },
    });
    expect(actRes).toMatchObject({ data: { status: 'checked', outcome: { status: 'granted' } } });

    // No direct Continue call: envResumeWaiter re-armed by envAssist.ipc polls ~1s later and auto-resumes via continueEnvBlockedRun.
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await f.awaitResumed();

    const elapsedMs = Date.now() - parkedAt;
    const replayed = f.replayedToolResult();
    process.stdout.write(`CALENDAR_ASK_157S ${JSON.stringify({
      elapsedMs,
      permissionRequestCount: f.permissionRequests.length,
      connectorCalls: f.connectorCalls(),
      resumes: f.resumes(),
      replayedToolResult: { toolCallId: replayed?.toolCallId, success: replayed?.success, output: replayed?.output },
      calendarDecisions: f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason),
    })}\n`);

    expect(elapsedMs).toBeGreaterThanOrEqual(157_000);
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.connectorCalls()).toBe(2);
    expect(f.resumes()).toBe(1);
    expect(replayed).toMatchObject({ toolCallId: f.toolCallId, success: true });
    expect(replayed?.output).toContain(TOMORROW_EVENT.title);
    expect(f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason)).toContain('parked_call_approval');
    expect(store.messages.find((m) => m.id === `env-assist:${card!.id}`)?.metadata?.envAssist).toMatchObject({ phase: 'resolved' });
  });

  it('outer-gate case (requiresPermission: true): approve once -> park -> grant -> replay succeeds with 1 total permission request', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'outerGate' });
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.connectorCalls()).toBe(1);

    await f.grantAndResume();

    const replayed = f.replayedToolResult();
    process.stdout.write(`CALENDAR_ASK_MAIN ${JSON.stringify({
      permissionRequestCount: f.permissionRequests.length,
      connectorCalls: f.connectorCalls(),
      resumes: f.resumes(),
      replayedToolResult: { toolCallId: replayed?.toolCallId, success: replayed?.success, output: replayed?.output },
      calendarDecisions: f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason),
    })}\n`);
    expect(f.permissionRequests).toHaveLength(1);
    expect(f.connectorCalls()).toBe(2);
    expect(replayed).toMatchObject({ toolCallId: f.toolCallId, success: true });
    expect(replayed?.output).toContain(TOMORROW_EVENT.title);
    expect(f.decisions.filter((d) => d.toolName === 'calendar').map((d) => d.reason)).toContain('parked_call_approval');
  });

  it('(a) after resume, a calendar call with different arguments still asks for approval', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real', followUpArgs: DIFFERENT_ARGS });
    expect(f.permissionRequests).toHaveLength(1);

    await f.grantAndResume();

    expect(f.replayedToolResult()).toMatchObject({ toolCallId: f.toolCallId, success: true });
    expect(f.permissionRequests).toHaveLength(2);
    expect(f.followUpResult()).toMatchObject({ success: true });
  });

  it('(b) credential older than PARKED_CALL_APPROVAL_TTL_MS does not authorize replay (fails closed and asks again)', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real', followUpArgs: TOMORROW_ARGS });
    expect(f.permissionRequests).toHaveLength(1);

    await f.grantAndResume(PARKED_CALL_APPROVAL_TTL_MS + 1);

    // Replay executor refuses new approval -> parked call did NOT execute on expired credential.
    expect(f.replayedToolResult()).toMatchObject({ toolCallId: f.toolCallId, success: false });
    expect(f.decisions.map((d) => d.reason)).not.toContain('parked_call_approval');
    // Follow-up in the resumed turn must ask the user again.
    expect(f.permissionRequests).toHaveLength(2);
    expect(f.followUpResult()).toMatchObject({ success: true });
  });

  it('(c) an auto-allowed calendar call (not user-approved) records nothing and cannot replay without fresh approval', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real', initialArgs: PREAPPROVED_ARGS, autoAllow: 'preApproved', followUpArgs: PREAPPROVED_ARGS });
    expect(f.permissionRequests).toHaveLength(0);

    await f.grantAndResume();

    expect(f.replayedToolResult()).toMatchObject({ toolCallId: f.toolCallId, success: false });
    expect(f.decisions.map((d) => d.reason)).not.toContain('parked_call_approval');
    expect(f.permissionRequests).toHaveLength(1);
  });

  it('(c-2) a machine-approved (approvalSource: auto-approve-level) calendar call records nothing', async () => {
    vi.useFakeTimers();
    const f = await setupCalendarAsk({ mode: 'real', autoAllow: 'autoSource', followUpArgs: TOMORROW_ARGS });
    expect(f.permissionRequests).toHaveLength(1);

    await f.grantAndResume();

    expect(f.replayedToolResult()).toMatchObject({ toolCallId: f.toolCallId, success: false });
    expect(f.decisions.map((d) => d.reason)).not.toContain('parked_call_approval');
    expect(f.permissionRequests).toHaveLength(2);
  });

  it('(scope guard) calendar only records for perm_calendars (not other blockers or write tools)', () => {
    recordParkedCallApproval({ sessionId: 'cal-ask-session', runId: 'cal-ask-run', tool: 'calendar', args: TOMORROW_ARGS, blockerClass: 'perm_automation' });
    recordParkedCallApproval({ sessionId: 'cal-ask-session', runId: 'cal-ask-run', tool: 'calendar', args: TOMORROW_ARGS });
    recordParkedCallApproval({ sessionId: 'cal-ask-session', runId: 'cal-ask-run', tool: 'calendar_create_event', args: TOMORROW_ARGS, blockerClass: 'perm_calendars' });
    expect(resolveParkedCallApproval({ toolName: 'calendar', params: TOMORROW_ARGS, sessionId: 'cal-ask-session', runId: 'cal-ask-run', blockedByOtherGate: false })).toBeNull();
    expect(resolveParkedCallApproval({ toolName: 'calendar_create_event', params: TOMORROW_ARGS, sessionId: 'cal-ask-session', runId: 'cal-ask-run', blockedByOtherGate: false })).toBeNull();
  });
});
