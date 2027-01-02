import Database from 'better-sqlite3';
import { clearParkedCallApprovals } from '../../../../src/host/permissions/parkedCallApproval';
import { clearHelperBlockerParks } from '../../../../src/host/agent/runtime/helperEnvBlock';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../../src/host/services/core/database/indexes';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutionEventRepository } from '../../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { getApplicationRunRegistry } from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { createApplicationNativeRecoveryPorts } from '../../../../src/host/app/nativeRecoveryHost';
import { continueParkedDurableRun } from '../../../../src/host/app/durableRunContinuation';
import { finalizeOrParkDurableRun } from '../../../../src/host/agent/orchestrator/durableRunTerminal';
import { AwaitingAutomationPermission } from '../../../../src/host/connectors/native/appleScriptFailure';
import { EnvBlockedError } from '../../../../src/host/permissions/envAssist/EnvBlockedError';
import { getProtocolRegistry } from '../../../../src/host/tools/protocolRegistry';
import { getDenialRegistry } from '../../../../src/host/security/denialRegistry';
import { getToolDefinitionWithCloudMeta } from '../../../../src/host/tools/dispatch/toolDefinitions';
import { setToolLedgerSink } from '../../../../src/host/tools/toolLedgerSink';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { mailDraftSchema } from '../../../../src/host/tools/modules/connectors/mailDraft.schema';
import { mailSendSchema } from '../../../../src/host/tools/modules/connectors/mailSend.schema';
import { getConnectorRegistry } from '../../../../src/host/connectors';
import { registerAgentContinueRoute } from '../../../../src/web/routes/registerAgentContinueRoute';
import { makeEngine } from './envResumeContext';
import { createLogger } from '../../../../src/host/services/infra/logger';
import type { ToolSchema } from '../../../../src/host/protocol/tools';
import type { Message, AgentEvent } from '../../../../src/shared/contract';
import type { TaskManager } from '../../../../src/host/task';
import type { Router } from 'express';
import type { EnvResumeProbeFactory } from '../../../../src/host/runtime/envResumeWaiter';
import type { ContextAssemblyCtx } from '../../../../src/host/agent/runtime/contextAssembly/shared';

const out = (label: string, value: unknown) => process.stdout.write(`${label} ${JSON.stringify(value)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const databasePorts: { current: Record<string, unknown> } = { current: {} };

// mail_draft 拒收保留域名收件人（RFC 2606），夹具用真实形态的地址。
export const MAIL_DRAFT_ARGS = { subject: 'Rollback plan 3', to: ['a@acme.com'], content: 'Steps to roll back.' };

export interface CuaHarnessOptions {
  toolName: `mcp__cua-driver__${string}`;
  args?: Record<string, unknown>;
}

/** Kill-timing options. The 1339ms first chunk is the measured cold model delay, owned by the kill test. */
export interface EnvResumeHarnessOptions {
  automation?: { tool: string; code: string; write: boolean; blockLookup?: boolean; args?: Record<string, unknown> };
  leaseDurationMs?: number;
  modelFirstChunkMs?: number;
  killAfterModelStartMs?: number;
  killAfterToolSave?: boolean;
  /** Optional fault hook at the calendar tool boundary (runs only after green() unblocks). */
  calendarExecute?: () => Promise<{ ok: true; output: string } | { ok: false; error: string; code?: string }>;
}

/** mail: the real mail_draft tool over a fake Mail connector that refuses (-1743) until green(), then saves one draft. */
export async function harness(
  workspace: string,
  file = ':memory:',
  sideEffect = false,
  calendar = false,
  mail = false,
  beforeResumedTurn?: () => Promise<void>,
  cua?: CuaHarnessOptions,
  options?: EnvResumeHarnessOptions,
) {
  const db = new Database(file);
  const logger = createLogger('EnvResumeFixture');
  applySchema(db, logger);
  applySessionsMigrations(db, logger);
  applyIndexes(db);
  const sessions = new SessionRepository(db);
  const events = new ToolExecutionEventRepository(db);
  const repository = new DurableRunRepository(db); repository.migrate();
  const registry = getApplicationRunRegistry(); registry.clear();
  const kernel = new DurableRunKernel({ stores: repository, ownerId: 'env-host', processInstanceId: `env-process-${process.pid}`, leaseDurationMs: options?.leaseDurationMs ?? 120_000 });
  registry.configureDurableKernel(kernel);
  const sessionId = 'env-session', runId = 'env-run', sourceId = 'env-source', toolCallId = 'env-call';
  // calendar: the real tool name, failing the way the native connector does (not_authorized), so the resolver decides to park.
  const automation = options?.automation;
  const name = automation ? automation.tool : cua ? cua.toolName : mail ? 'mail_draft' : calendar ? 'calendar' : sideEffect ? 'env_fixture_write' : 'env_fixture_read';
  const protocol = getProtocolRegistry();
  let blocked = true, executions = 0, resumes = 0;
  const seenCalls: string[] = [], seenRuns: string[] = [];
  const callArgs: Record<string, unknown> = automation
    ? (automation.args ?? (automation.write ? name.startsWith('mail') ? MAIL_DRAFT_ARGS : { title: 'Fixture', list: 'Fixture', reminder_id: '1', completed: true }
      : { action: name === 'mail' ? 'list_messages' : 'list_reminders' }))
    : cua ? (cua.args ?? {}) : mail ? MAIL_DRAFT_ARGS : {};
  const resumedEvents: AgentEvent[] = [];
  const resumedResults: Array<{ toolCallId: string; success: boolean; output?: string; error?: string }> = [];
  /** mail only: how the resumed model turn re-issues the draft (default: identical arguments, same run, once). */
  const reissue: { args?: Record<string, unknown>; runId?: string; twice?: boolean; tool?: string; force?: boolean; preapproveInitial?: boolean;
    /** The run is the user's own foreground turn; after the refusal the model tries once more through the engine, then replies. */
    declinedByUser?: boolean } = {};
  const write = automation?.write ?? sideEffect;
  const schema: ToolSchema = { name, description: 'Environment recovery fixture', inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'string' }, category: automation ? 'mcp' : 'network', permissionLevel: write ? 'write' : 'read', readOnly: !write, requiresPermission: !!automation && write };
  const mailConnector = {
    id: 'mail', label: 'Mail', capabilities: ['draft_message'], getStatus: async () => ({ connected: true, capabilities: [] }),
    execute: async (_action: string, payload: Record<string, unknown>) => {
      executions++; mailAttempts.push(payload.subject as string);
      if (blocked) throw Object.assign(new Error('Command failed: osascript\nexecution error: Not authorized to send Apple events to Mail. (-1743)'), { stderr: 'Not authorized to send Apple events to Mail. (-1743)' });
      saved++;
      return { data: { subject: payload.subject, to: payload.to, cc: [], bcc: [], attachments: [], saved: true } };
    },
  };
  const approvalCardDetails: Array<{ tool: string; approvedBeforeRestart?: unknown; forceConfirm?: boolean }> = [];
  const mailAttempts: string[] = []; let saved = 0;
  const hangAfterCheckpoint = async () => {
    const latest = await repository.getLatest(runId);
    const state = (latest?.state ?? null) as { phase?: string; operationId?: string; envResumePending?: unknown } | null;
    process.stdout.write(`KILL_SESSION ${JSON.stringify({
      status: sessions.getSession(sessionId)?.status,
      attempts: mailAttempts.length,
      saved,
      phase: state?.phase ?? null,
      operationId: state?.operationId ?? null,
      envResumePending: state?.envResumePending ?? null,
    })}\n`);
    process.stdout.write(`READY ${process.pid}\n`);
    await new Promise<never>(() => {});
  };
  // The connector tools only register on darwin; CI runs Linux, so register the real module (and connector) explicitly there.
  const registeredMailDraft = mail && !protocol.has('mail_draft');
  if (registeredMailDraft) protocol.register(mailDraftSchema, async () => (await import('../../../../src/host/tools/modules/connectors/mailDraft')).mailDraftModule);
  const registeredMailSend = mail && !protocol.has('mail_send');
  if (registeredMailSend) protocol.register(mailSendSchema, async () => (await import('../../../../src/host/tools/modules/connectors/mailSend')).mailSendModule);
  if (mail) getConnectorRegistry().register(mailConnector);
  else if (!cua) protocol.register(schema, async () => ({ schema, createHandler: () => ({ schema, execute: async (args, context, canUseTool) => {
    if (automation) {
      const permit = await canUseTool(name, args);
      if (!permit.allow) return { ok: false, error: 'Approval required', code: 'PERMISSION_DENIED' };
    }
    executions++; seenCalls.push(context.currentToolCallId!); seenRuns.push(context.runId!);
    if (blocked && calendar) return { ok: false, error: 'Calendar not authorized', code: 'not_authorized' };
    if (blocked && automation) return { ok: false, error: 'Fixture connector result', code: automation.code };
    if (blocked) throw new EnvBlockedError('perm_automation', 'mail', context.currentToolCallId!);
    if (calendar && options?.calendarExecute) return await options.calendarExecute();
    return { ok: true, output: 'green tool result' };
  } }) }));
  if (automation && (name === 'reminders_update' || name === 'reminders_delete')) getConnectorRegistry().register({
    id: 'reminders', label: 'Fixture', capabilities: ['get_reminder'], getStatus: async () => ({ connected: true, capabilities: [] }),
    execute: async () => {
      if (blocked && automation.blockLookup) {
        if (automation.code === 'awaiting_permission') throw new AwaitingAutomationPermission();
        throw Object.assign(new Error('Command failed: lookup'), { stderr: 'Not authorized to send Apple events (-1743)' });
      }
      return { data: { title: 'Fixture' } };
    },
  });
  setToolLedgerSink({
    appendToolExecutionBegin: (input) => events.appendBegin(input),
    appendToolExecutionComplete: (input) => events.appendComplete(input),
    appendPermissionDecision: (input) => out('PERMISSION_DECISION', input),
  });
  const messages = () => sessions.getMessages(sessionId);
  const persist = async (_session: string, message: Message) => { sessions.addMessage(sessionId, message); };
  const tasks = {
    getSessionState: () => ({ status: 'idle' }),
    resumeExistingDurableRun: async (_session: string, resumedId: string, history: Message[]) => {
      resumes++;
      out('MODEL_HISTORY', history);
      if (resumedId !== runId) throw new Error('run identity changed');
      sessions.updateSession(sessionId, { status: 'running' });
      const handle = registry.adoptRecoveredRun({ runId, sessionId, workspace, cwd: workspace });
      await beforeResumedTurn?.();
      if (cua) {
        sessions.addMessage(sessionId, { id: 'env-assistant-2', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'env-call-2', name, arguments: callArgs }] });
        const { ctx, engine } = makeEngine(executor().execute.bind(executor()) as never);
        Object.assign(ctx, { workingDirectory: workspace, runId, sessionId, messages: messages(), onEvent: (event: AgentEvent) => { resumedEvents.push(event); } });
        const again = await engine.executeToolsWithHooks([{ id: 'env-call-2', name, arguments: callArgs }]);
        for (const r of again) resumedResults.push({ toolCallId: r.toolCallId, success: r.success, output: r.output, error: r.error });
        if (again.length > 0) {
          sessions.addMessage(sessionId, { id: 'env-tool-2', role: 'tool', content: '', timestamp: Date.now(), toolResults: again });
        }
        await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: !ctx.control.isCancelled, cancelled: ctx.control.isCancelled });
        registry.unregister(runId, handle);
        sessions.updateSession(sessionId, { status: 'idle' });
        return;
      }
      if (mail || (automation && !history.some((m) => m.toolResults?.some((r) => r.toolCallId === toolCallId
        && (r.success || r.error?.includes('user declined')))))) {
        // The model's next turn: it reads the recorded "not run" result and issues mail_draft again, once, through the production executor.
        if (options?.modelFirstChunkMs !== undefined) {
          const firstChunkMs = options.modelFirstChunkMs;
          const killAfterMs = options.killAfterModelStartMs;
          const { withNativeModelOperation } = await import('../../../../src/host/agent/runtime/contextAssembly/nativeModelCheckpoint');
          const modelCtx = {
            runtime: {
              runId,
              messages: messages(),
              turn: { currentTurnId: 'env-turn-resume' },
              control: { isCancelled: false, isInterrupted: false },
            },
          } as ContextAssemblyCtx;
          await withNativeModelOperation(modelCtx, { provider: 'openai', model: 'fixture' }, new AbortController().signal, async () => {
            if (killAfterMs !== undefined) {
              await sleep(killAfterMs);
              await hangAfterCheckpoint();
            }
            await sleep(firstChunkMs);
            return { text: 'fixture-chunk' };
          });
        }
        if (reissue.declinedByUser) {
          sessions.addMessage(sessionId, { id: 'env-assistant-2', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'env-call-2', name, arguments: callArgs }] });
          const { ctx, engine } = makeEngine(executor().execute.bind(executor()) as never);
          Object.assign(ctx, { workingDirectory: workspace, runId, sessionId, messages: messages() });
          const again = await engine.executeToolsWithHooks([{ id: 'env-call-2', name, arguments: callArgs }]);
          sessions.addMessage(sessionId, { id: 'env-tool-2', role: 'tool', content: '', timestamp: Date.now() + 1, toolResults: again });
          sessions.addMessage(sessionId, { id: 'env-reply', role: 'assistant', content: 'The draft was not saved because access to Mail is off.', timestamp: Date.now() + 2 });
          await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: true });
          registry.unregister(runId, handle);
          return;
        }
        sessions.addMessage(sessionId, { id: 'env-assistant-2', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'env-call-2', name, arguments: callArgs }] });
        const again = await executor(reissue.force).execute(reissue.tool ?? name, reissue.args ?? callArgs, { runId: reissue.runId ?? runId, sessionId, sourceMessageId: sourceId, currentToolCallId: 'env-call-2' });
        sessions.addMessage(sessionId, { id: 'env-tool-2', role: 'tool', content: '', timestamp: Date.now(), toolResults: [{ toolCallId: 'env-call-2', success: again.success, output: again.output, error: again.error }] });
        if (options?.killAfterToolSave) await hangAfterCheckpoint();
        if (reissue.twice) await executor().execute(name, reissue.args ?? callArgs, { runId, sessionId, sourceMessageId: sourceId, currentToolCallId: 'env-call-3' });
      }
      await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: true });
      registry.unregister(runId, handle);
      sessions.updateSession(sessionId, { status: 'idle' });
    },
  } as unknown as TaskManager;
  // A resumed run keeps going after the test saw `resumes > 0`; tests await it so its tail cannot leak into the next test's fixture.
  let resumeInflight: Promise<unknown> = Promise.resolve();
  const rawResume = tasks.resumeExistingDurableRun.bind(tasks);
  (tasks as { resumeExistingDurableRun: typeof rawResume }).resumeExistingDurableRun = (...args) => {
    const running = rawResume(...args); resumeInflight = running.catch(() => undefined); return running;
  };
  databasePorts.current = {
    getSession: (id: string) => sessions.getSession(id),
    getMessages: () => messages(),
    updateMessage: (id: string, message: Message, session: string) => sessions.updateMessage(id, message, session),
    getToolExecutionsBySession: (id: string) => events.getBySession(id),
    addMessage: (id: string, message: Message) => sessions.addMessage(id, message),
    appendToolExecutionComplete: (input: Parameters<typeof events.appendComplete>[0]) => events.appendComplete(input),
  };
  const executor = (forcePermissionHandler = false) => {
    const instance = new ToolExecutor({ workingDirectory: workspace, forcePermissionHandler, requestPermission: mail || automation ? async (request) => {
      const sticky = getDenialRegistry().refuseIfGoalDenied(request);
      if (sticky) return sticky;
      const { approvedBeforeRestart } = request.details;
      approvalCardDetails.push({ tool: request.tool, ...(approvedBeforeRestart !== undefined ? { approvedBeforeRestart } : {}),
        ...(automation ? { forceConfirm: request.forceConfirm === true } : {}) });
      return { approved: true, approvalSource: 'user' as const };
    } : async () => false });
    instance.setAuditEnabled(false); return instance;
  };
  const ports = createApplicationNativeRecoveryPorts(registry, {
    sessions: { getMessages: async () => messages(), updateMessage: async () => {} }, tasks,
    persistToolMessage: persist, resolveToolDefinition: getToolDefinitionWithCloudMeta,
    toolExecutions: (id) => events.getBySession(id),
    storedToolReplaySafety: (_id, executionId) => events.getBySession(sessionId).find((event) => event.executionId === executionId && event.phase === 'begin')?.replaySafety ?? null,
    acknowledgeToolRecovery: (_id, executionId, toolName) => { if (executionId) events.appendComplete({ executionId, sessionId, toolName, status: 'recovered', recordedAt: Date.now() }); },
    executeTool: async (input) => {
      const plan = await registry.getDurableRehydrationPlan(runId);
      const handle = registry.bindRecoveredHandle(plan, workspace);
      const release = () => { registry.unregister(runId, handle); };
      input.signal?.addEventListener('abort', release, { once: true });
      try { return await executor().execute(input.name, input.arguments, { runId, sessionId, sourceMessageId: sourceId, currentToolCallId: input.toolCallId }); }
      finally {
        input.signal?.removeEventListener('abort', release);
        registry.unregister(runId, handle);
      }
    },
  });
  const continueRun = (extra?: { expectedRunId?: string; autoRecovery?: { calendarFallback?: boolean; timeoutMs?: number }; ports?: typeof ports }) => continueParkedDurableRun({
    sessionId, runRegistry: registry, taskManager: tasks, getMessages: async () => messages(),
    ...(extra?.expectedRunId ? { expectedRunId: extra.expectedRunId } : {}),
    ...(extra?.autoRecovery ? { autoRecovery: extra.autoRecovery } : {}),
    envRecoveryPorts: extra?.ports ?? (automation ? undefined : ports),
  });
  return { db, registry, repository, sessions, messages, tasks, ports, continueRun, kernel, reissue,
    counts: () => ({ executions, resumes, seenCalls, seenRuns }),
    resumedOutcome: () => ({ events: [...resumedEvents], results: [...resumedResults] }),
    mailSaved: () => ({ attempts: mailAttempts.length, saved }),
    mailSubjects: () => [...mailAttempts],
    approvalCards: () => approvalCardDetails.map(({ tool }) => tool),
    approvalCardDetails: () => [...approvalCardDetails],
    resumeIdle: async () => { await resumeInflight; },
    green: () => { blocked = false; },
    wire: (probe: ReturnType<EnvResumeProbeFactory>) => {
      // Exercise the production route registration; wrap only TaskManager's model sink.
      registerAgentContinueRoute({ post: () => {} } as unknown as Router, registry, () => tasks, async () => messages(), () => probe);
    },
    wireFactory: (probeFactory: EnvResumeProbeFactory) => {
      registerAgentContinueRoute({ post: () => {} } as unknown as Router, registry, () => tasks, async () => messages(), probeFactory);
    },
    runUnparkable: async (options?: { registration?: 'auxiliary' }) => {
      sessions.createSessionWithId(sessionId, { title: 'Environment fixture', modelConfig: { provider: 'openai', model: 'fixture' }, workingDirectory: workspace });
      sessions.addMessage(sessionId, { id: sourceId, role: 'user', content: 'Look at the screen', timestamp: 1 });
      sessions.addMessage(sessionId, { id: 'env-assistant', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: toolCallId, name, arguments: callArgs }] });
      let parentHandle: Awaited<ReturnType<typeof registry.startDurable>> | undefined;
      let childHandle: Awaited<ReturnType<typeof registry.startAuxiliaryDurableChild>> | undefined;
      let activeRunId = runId;
      if (options?.registration === 'auxiliary') {
        parentHandle = await registry.startDurable({ runId: 'env-parent-run', sessionId, workspace, cwd: workspace });
        activeRunId = 'env-child-run';
        childHandle = await registry.startAuxiliaryDurableChild({ runId: activeRunId, sessionId, workspace, cwd: workspace }, 'env-parent-run');
      }
      try {
        const { ctx, engine } = makeEngine(executor().execute.bind(executor()) as never);
        Object.assign(ctx, { workingDirectory: workspace, runId: activeRunId, sessionId, messages: messages() });
        const emitted: AgentEvent[] = []; Object.assign(ctx, { onEvent: (event: AgentEvent) => { emitted.push(event); } });
        const results = await engine.executeToolsWithHooks([{ id: toolCallId, name, arguments: callArgs }]);
        return { ctx, emitted, results };
      } finally {
        if (childHandle) registry.unregister(activeRunId, childHandle);
        if (parentHandle) registry.unregister('env-parent-run', parentHandle);
      }
    },
    park: async (siblingToolCallId?: string, expectPark = true) => {
      const toolCalls = [toolCallId, ...(siblingToolCallId ? [siblingToolCallId] : [])]
        .map((id) => ({ id, name, arguments: callArgs }));
      sessions.createSessionWithId(sessionId, { title: 'Environment fixture', modelConfig: { provider: 'openai', model: 'fixture' }, workingDirectory: workspace });
      sessions.addMessage(sessionId, { id: sourceId, role: 'user', content: 'Read the email', timestamp: 1 });
      sessions.addMessage(sessionId, { id: 'env-assistant', role: 'assistant', content: '', timestamp: 2, toolCalls });
      const handle = await registry.startDurable({ runId, sessionId, workspace, cwd: workspace });
      const { ctx, engine } = makeEngine(executor().execute.bind(executor()) as never);
      Object.assign(ctx, { workingDirectory: workspace, runId, sessionId, messages: messages() });
      if (reissue.preapproveInitial) ctx.control.preApprovedTools.add('mail_draft');
      if (reissue.declinedByUser) Object.assign(ctx, { foregroundToolFace: true });
      const emitted: AgentEvent[] = []; Object.assign(ctx, { onEvent: (event: AgentEvent) => { emitted.push(event); } });
      const results = await engine.executeToolsWithHooks(toolCalls);
      if (!expectPark) {
        await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: !ctx.control.isCancelled, cancelled: ctx.control.isCancelled });
        return { ctx, emitted, results };
      }
      if (!ctx.control.isCancelled) throw new Error(`Engine did not cancel: ${JSON.stringify(emitted)}`);
      await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: false, cancelled: ctx.control.isCancelled });
      out('PARK_ENVELOPE', db.prepare('SELECT envelope_json FROM durable_runs').all());
      out('PARK_EVENT', db.prepare("SELECT event_type,event_json FROM durable_run_events WHERE event_type='run_interrupted'").all());
      return { ctx, emitted, results };
    },
    dump: () => {
      out('MESSAGES', db.prepare('SELECT id,role,content,tool_calls,tool_results FROM messages ORDER BY timestamp').all());
      out('TOOL_EVENTS', db.prepare('SELECT * FROM tool_execution_events').all());
      out('COUNTS', { executions, resumes, seenCalls, seenRuns });
    },
    close: () => { clearParkedCallApprovals(runId); clearHelperBlockerParks(runId); registry.clear(); db.close(); if (mail) getConnectorRegistry().unregister('mail'); if (automation && (name === 'reminders_update' || name === 'reminders_delete')) getConnectorRegistry().unregister('reminders'); if (registeredMailSend) protocol.unregister('mail_send'); if (!cua && (!mail || registeredMailDraft)) protocol.unregister(name); },
  };
}
