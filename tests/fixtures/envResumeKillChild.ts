// Run with node --import tsx; caller provides an isolated data directory.
// The recover children run with DEBUG=true so the EnvResumeWaiter INFO/WARN lines
// reach stderr (CLI mode gates info/warn at the logger instance level otherwise);
// this fixture taps stderr to keep its own invariants and replays the lines verbatim.
// Modes:
//   park            — park an env_blocked run (read tool), print READY, hold the process for SIGKILL
//   park-write      — same with the sideEffect (write) fixture tool
//   recover         — restart: startup observes only, then the user returns via entry (a) REST GET /sessions/:id
//   recover-domain  — same via entry (b) domain session load (desktop context through the shared route table)
//   recover-repeat  — entry (a) three times inside one poll interval (exactly one loop may arm)
//   recover-noentry — user never returns: green probe registered, no entry call
//   recover-timeout — user returns, probe stays red, ENV_RESUME_TIMEOUT_MS elapses (time-warped, see below)
//   recover-write   — sideEffect fixture through entry (a): write tool must not re-execute
//   park-mail       — real mail_draft refused (-1743) → env_blocked park
//   park-mail-continuing — grant turns green; hold inside the continued turn before its first model call
//   park-mail-model-<ms> — grant, then kill <ms> after the resumed model call checkpoints (first chunk is 1339ms)
//   park-mail-tool    — grant, model chunk, kill after the resumed mail_draft checkpoint has saved
//   park-mail-early   — grant, hold before the model call, short lease; recover enters before reclaim
//   recover-mail    — kill before grant: restart, user returns, probe red then green → one draft
//   recover-mail-granted — kill after grant, before resume: restart with the grant already in place → one draft
//   recover-mail-model / recover-mail-model-domain — reclaim first, then REST or domain return
//   recover-mail-tool — crash review after the draft is saved; return must not issue a second draft
//   recover-mail-early / recover-mail-early-domain — entry before the production sweeper reclaims
//   park-mail-preapproved — park without a human card; recover with the same arguments
//   recover-mail-{recipient,subject,body,other-run} — restart and vary one part of the approval identity
import http from 'node:http';
import { harness, MAIL_DRAFT_ARGS } from '../unit/host/runtime/envResumeHarness';
import { registerEnvResumeContinuer } from '../../src/host/runtime/envResumeWaiter';
import { DurableRecoveryDispatcher } from '../../src/host/runtime/durableRecoveryDispatcher';
import { NativeRecoveryHost } from '../../src/host/runtime/nativeRecoveryHost';
import { createDurableRecoveryRuntime } from '../../src/host/runtime/durableRecoveryRuntime';
import { createNativeRecoveryHandler } from '../../src/host/runtime/durableRecoveryHandlers';
import { createLogger } from '../../src/host/services/infra/logger';
import type { EnvAssistNotice } from '../../src/shared/contract/envAssist';
import type { Message } from '../../src/shared/contract';

const [mode, workspace, file, crashPoint, parkPidArg] = process.argv.slice(2);
/** Measured cold first-chunk delay. Offsets 200/500/1000 all fall before it. Owned by the kill test, not product constants. */
const MODEL_FIRST_CHUNK_MS = 1339;
const EARLY_LEASE_MS = 8_000;
if (!workspace || !file) throw new Error('mode, workspace and database are required');
const sideEffect = mode.endsWith('-write');
const mail = mode.startsWith('park-mail') || mode.startsWith('recover-mail');
const calendar = mode === 'park-calendar' || mode.startsWith('recover-calendar');
const continuingCrash = crashPoint === 'park-mail-continuing';

/** Fixture-only time warp for timeout modes so production timeout constants fire quickly. */
function warpLongTimeouts(minMs = 100_000, divisor = 100): void {
  const realSetTimeout: typeof globalThis.setTimeout = globalThis.setTimeout.bind(globalThis);
  globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
    realSetTimeout(handler, typeof timeout === 'number' && timeout >= minMs ? timeout / divisor : timeout, ...args)) as typeof globalThis.setTimeout;
}

const waiterLines: string[] = [];
if (!mode.startsWith('park')) {
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: Uint8Array | string, ...rest: unknown[]) => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    if (text.includes('Environment auto-continue')) waiterLines.push(text.trimEnd());
    return originalStderrWrite(chunk, ...(rest as []));
  }) as typeof process.stderr.write;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor<T>(predicate: () => T | Promise<T | undefined> | undefined, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) return undefined;
    await sleep(25);
  }
}

/** Entry (a): the real REST sessions router on a real HTTP server, fake SessionManager deps. */
async function returnViaRest(fixture: Awaited<ReturnType<typeof harness>>, cwd: string): Promise<void> {
  const { default: express } = await import('express');
  const { createSessionsRouter } = await import('../../src/web/routes/sessions');
  const deps = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    tryGetSessionManager: async () => ({
      restoreSession: async () => ({ id: 'env-session', title: 'Environment fixture', workingDirectory: cwd, createdAt: 1, updatedAt: 1, messages: fixture.messages() }),
    }),
    getSupabaseForSession: async () => null,
  } as unknown as Parameters<typeof createSessionsRouter>[0];
  const app = express();
  app.use('/api', createSessionsRouter(deps));
  const server = await new Promise<http.Server>((resolve) => { const next = app.listen(0, '127.0.0.1', () => resolve(next)); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected TCP test server address');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sessions/env-session`);
    const body = await response.json() as { success: boolean; data?: { id?: string; activeRun?: boolean } };
    console.log('ENTRY_REST', JSON.stringify({ status: response.status, success: body.success, id: body.data?.id, activeRun: body.data?.activeRun }));
  } finally {
    server.close();
  }
}

/** Entry (b): the shared domain session-load handler with the production desktop context factory. */
async function returnViaDomain(cwd: string, messages: Message[] = []): Promise<void> {
  const { createDesktopSessionContext, sessionRoutes } = await import('../../src/host/ipc/domainRoutes/sessionRoutes');
  const session = { id: 'env-session', title: 'Environment fixture', workingDirectory: cwd, createdAt: 1, updatedAt: 1, messages };
  const getAppService = ((): unknown => ({ loadSession: async () => session })) as Parameters<typeof createDesktopSessionContext>[0];
  const ctx = createDesktopSessionContext(getAppService);
  const loaded = await sessionRoutes.actions.load(ctx, { sessionId: 'env-session' });
  console.log('ENTRY_DOMAIN', JSON.stringify({ id: (loaded as { id?: string } | null)?.id ?? null }));
}

function mailDraftLine(fixture: Awaited<ReturnType<typeof harness>>): string {
  const results = fixture.messages().filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []);
  const saves = results.filter((result) => result.success && result.toolCallId === 'env-call-2').length;
  return JSON.stringify({ ...fixture.mailSaved(), saves, parkedResult: results.find((result) => result.toolCallId === 'env-call')?.error });
}

/** The harness session manager does not write the production card. Persist the emitted notice so a pre-reclaim return can key the retry. */
function persistEnvCard(fixture: Awaited<ReturnType<typeof harness>>, emitted: Array<{ type?: string; data?: unknown }>): void {
  const already = fixture.messages().findLast((message) => message.metadata?.envAssist?.runId === 'env-run');
  if (already?.metadata?.envAssist) {
    console.log('ENV_CARD', JSON.stringify({ fromEvent: true, alreadyPersisted: true, id: already.metadata.envAssist.id }));
    return;
  }
  const eventNotice = emitted.find((event) => event.type === 'env_assist_notice')?.data as EnvAssistNotice | undefined;
  const notice: EnvAssistNotice = eventNotice?.runId ? eventNotice : {
    id: 'env-run|perm_automation|mail',
    sessionId: 'env-session',
    runId: 'env-run',
    class: 'perm_automation',
    target: { id: 'mail', labelKey: 'env.target.mail' },
    phase: 'needs_user',
    sentenceKey: 'env.sentence.automation',
    resume: { mode: 'auto' },
    parkedToolCallId: 'env-call',
    updatedAt: Date.now(),
  };
  console.log('ENV_CARD', JSON.stringify({ fromEvent: Boolean(eventNotice?.runId), id: notice.id, runId: notice.runId, class: notice.class, phase: notice.phase }));
  fixture.sessions.addMessage('env-session', {
    id: `env-assist:${notice.id}`, role: 'assistant', content: '', timestamp: notice.updatedAt, metadata: { envAssist: notice },
  });
}

async function waitUntilParkDead(pid: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw error;
    }
    await sleep(50);
  }
  throw new Error(`park process ${pid} still alive`);
}

/** Session return is printed before the production sweeper can reclaim the still-valid lease. */
async function runEarlyRecover(): Promise<void> {
  process.stdout.write('BOOTED\n');
  const parkPid = Number(parkPidArg);
  if (!Number.isInteger(parkPid) || parkPid <= 0) throw new Error('park pid required before reclaim');
  await waitUntilParkDead(parkPid);
  const fixture = await harness(workspace, file, false, false, true, undefined, undefined, { leaseDurationMs: EARLY_LEASE_MS });
  fixture.green();
  let probeCalls = 0;
  registerEnvResumeContinuer(async () => fixture.continueRun(), () => () => { probeCalls++; return Promise.resolve('green'); });
  let recoveredAutomatically = 0;
  const native = createNativeRecoveryHandler({ registry: fixture.registry, ports: fixture.ports });
  const runtime = createDurableRecoveryRuntime({
    registry: fixture.registry,
    kernel: fixture.kernel,
    dataDir: process.env.CODE_AGENT_DATA_DIR ?? workspace,
    nativeRecoveryPorts: fixture.ports,
    handlerOverrides: {
      native: { ...native, recover: async (plan, now, onAutoResumeStart) => { recoveredAutomatically++; return native.recover(plan, now, onAutoResumeStart); } },
    },
  });
  try {
    const startup = await runtime.recoverAndDispatch(Date.now());
    console.log('STARTUP_DISPATCH', JSON.stringify(startup));
    console.log('STARTUP_PARK', JSON.stringify(await fixture.repository.get('env-run')));
    console.log('STARTUP_AUTO_CONTINUES', fixture.counts().resumes, 'RECOVERY_HANDLER_CALLS', recoveredAutomatically);
    if (fixture.counts().resumes !== 0 || recoveredAutomatically !== 0 || startup.length !== 0) throw new Error('startup automatically continued');
    runtime.startSweeper(Math.floor(EARLY_LEASE_MS / 2));
    if (mode.endsWith('-domain')) await returnViaDomain(workspace, fixture.messages());
    else await returnViaRest(fixture, workspace);
    const reclaimed = await waitFor(async () => {
      const envelope = await fixture.repository.get('env-run');
      return envelope?.status === 'waiting' && envelope.interruptCause === 'env_blocked' ? envelope : undefined;
    }, 30_000);
    const latest = await fixture.repository.getLatest('env-run');
    console.log('AFTER_RECLAIM', JSON.stringify(reclaimed ?? await fixture.repository.get('env-run')));
    console.log('AFTER_RECLAIM_STATE', JSON.stringify(latest?.state ?? null));
    if (!reclaimed) throw new Error('lease reclaim did not re-park env_blocked');
    const completed = await waitFor(async () => ((await fixture.repository.get('env-run'))?.status === 'completed' ? true : undefined), 30_000);
    const envelope = await fixture.repository.get('env-run');
    console.log('AFTER_GREEN', JSON.stringify(envelope));
    console.log('SESSION', JSON.stringify({ status: fixture.sessions.getSession('env-session')?.status }));
    console.log('MAIL_DRAFT', mailDraftLine(fixture));
    console.log('APPROVAL_CARDS', JSON.stringify(fixture.approvalCards()));
    console.log('PROBE_CALLS', probeCalls);
    for (const line of waiterLines) console.log('WAITER_LOG', line);
    fixture.dump();
    if (!completed || envelope?.status !== 'completed' || fixture.sessions.getSession('env-session')?.status !== 'idle') throw new Error('early return did not finish idle');
    if (envelope.interruptCause === 'env_blocked') throw new Error('completed run still env_blocked');
    const draft = JSON.parse(mailDraftLine(fixture)) as { saves: number; saved: number };
    if (draft.saves !== 1 || draft.saved !== 1) throw new Error('expected exactly one saved draft');
  } finally {
    await runtime.shutdown();
    fixture.close();
  }
  process.exit(0);
}

if (mode.startsWith('park')) {
  const modelOffset = /^park-mail-model-(\d+)$/.exec(mode);
  const offsetMs = modelOffset ? Number(modelOffset[1]) : undefined;
  const toolKill = mode === 'park-mail-tool';
  const early = mode === 'park-mail-early';
  const holdLive = continuingCrash || early;
  const resumedGrant = holdLive || offsetMs !== undefined || toolKill;
  const holdBeforeResumedTurn = async () => {
    const envelope = await fixture.repository.get('env-run');
    const latest = await fixture.repository.getLatest('env-run');
    const state = (latest?.state ?? null) as { phase?: string; envResumePending?: unknown } | null;
    console.log('INSIDE_CONTINUATION', JSON.stringify(envelope));
    console.log('KILL_SESSION', JSON.stringify({
      status: fixture.sessions.getSession('env-session')?.status,
      ...fixture.mailSaved(),
      runStatus: envelope?.status ?? null,
      interruptCause: envelope?.interruptCause ?? null,
      phase: state?.phase ?? null,
      envResumePending: state?.envResumePending ?? null,
    }));
    if (envelope?.status !== 'running' || fixture.mailSaved().saved !== 0) throw new Error('did not reach the live continuation before saving');
    process.stdout.write(`READY ${process.pid}\n`);
    await new Promise<never>(() => {});
  };
  const fixture: Awaited<ReturnType<typeof harness>> = await harness(
    workspace, file, sideEffect, calendar, mail, holdLive ? holdBeforeResumedTurn : undefined, undefined,
    early || offsetMs !== undefined || toolKill ? {
      ...(early ? { leaseDurationMs: EARLY_LEASE_MS } : {}),
      ...(offsetMs !== undefined || toolKill ? { modelFirstChunkMs: MODEL_FIRST_CHUNK_MS } : {}),
      ...(offsetMs !== undefined ? { killAfterModelStartMs: offsetMs } : {}),
      ...(toolKill ? { killAfterToolSave: true } : {}),
    } : undefined,
  );
  if (mode === 'park-mail-preapproved') fixture.reissue.preapproveInitial = true;
  if (resumedGrant) {
    let grant = false;
    registerEnvResumeContinuer(async () => fixture.continueRun(), () => async () => grant ? 'green' : 'red');
    const parked = await fixture.park();
    if (early) persistEnvCard(fixture, parked.emitted);
    fixture.green();
    grant = true;
  } else {
    await fixture.park();
    if (mail) console.log('PARK_APPROVAL_CARDS', JSON.stringify(fixture.approvalCardDetails()));
    process.stdout.write(`READY ${process.pid}\n`);
  }
  setInterval(() => {}, 1_000);
} else if (mode.startsWith('recover-mail-early')) {
  await runEarlyRecover();
} else {
  const modelRecover = mode === 'recover-mail-model' || mode === 'recover-mail-model-domain';
  const toolRecover = mode === 'recover-mail-tool';
  if (mode === 'recover-timeout') warpLongTimeouts();
  if (mode === 'recover-calendar-timeout') warpLongTimeouts(10_000, 20);
  let calendarPostRestartCalls = 0;
  let releaseCalendarDelayed: ((value: { ok: true; output: string }) => void) | undefined;
  let releaseCalendarRetry: ((value: { ok: true; output: string }) => void) | undefined;
  const calendarExecute = calendar
    ? async () => {
        calendarPostRestartCalls += 1;
        if (mode === 'recover-calendar-fail' && calendarPostRestartCalls === 1) {
          return { ok: false as const, error: 'Calendar read failed', code: 'read_failed' };
        }
        if (mode === 'recover-calendar-timeout' && calendarPostRestartCalls === 1) {
          return await new Promise<{ ok: true; output: string }>((resolve) => { releaseCalendarDelayed = resolve; });
        }
        if (mode === 'recover-calendar-timeout' && calendarPostRestartCalls === 2) {
          return await new Promise<{ ok: true; output: string }>((resolve) => { releaseCalendarRetry = resolve; });
        }
        return { ok: true as const, output: '- [Project] Project handover' };
      }
    : undefined;
  const fixture = await harness(
    workspace, file, sideEffect, calendar, mail, undefined, undefined,
    modelRecover || toolRecover || calendarExecute ? {
      ...(modelRecover || toolRecover ? { modelFirstChunkMs: MODEL_FIRST_CHUNK_MS } : {}),
      ...(calendarExecute ? { calendarExecute } : {}),
    } : undefined,
  );
  const changedArgs: Record<string, Partial<typeof MAIL_DRAFT_ARGS>> = {
    'recover-mail-recipient': { to: ['b@acme.com'] },
    'recover-mail-subject': { subject: 'Updated rollback plan' },
    'recover-mail-body': { content: 'Updated rollback steps.' },
  };
  if (changedArgs[mode]) fixture.reissue.args = { ...MAIL_DRAFT_ARGS, ...changedArgs[mode] };
  if (mode === 'recover-mail-other-run') fixture.reissue.runId = 'other-run';
  if (mode === 'recover-mail-granted' || modelRecover || toolRecover || calendar) fixture.green();
  let probeCalls = 0;
  let probeState: 'red' | 'green' = mode === 'recover-noentry' || mode === 'recover-mail-granted' || modelRecover || toolRecover || calendar ? 'green' : 'red';
  let continueServer: http.Server | undefined;
  let continueUrl = '';
  if (calendar) {
    const [{ default: express }, { AgentContinueBodySchema }] = await Promise.all([
      import('express'),
      import('../../src/web/routes/agentBodySchemas'),
    ]);
    // Register the production waiter continuer + HTTP /api/continue using the fixture's SQLite recovery ports.
    registerEnvResumeContinuer(
      async ({ runId, autoRecovery }) => fixture.continueRun({ expectedRunId: runId, autoRecovery }),
      () => () => { probeCalls++; return Promise.resolve(probeState); },
    );
    const app = express();
    app.use(express.json());
    app.post('/api/continue', async (req, res) => {
      const parsed = AgentContinueBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) { res.status(400).json({ success: false }); return; }
      try {
        const result = await fixture.continueRun({ expectedRunId: parsed.data.expectedRunId });
        res.json({ success: true, data: result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message.includes('already continuing') || message.includes('already running')
          || message.includes('No parked durable run') || message.includes('Environment continuation run changed')
          ? 409
          : 500;
        res.status(status).json({ success: false, error: { code: 'CONTINUE_FAILED', message } });
      }
    });
    continueServer = await new Promise<http.Server>((resolve) => { const next = app.listen(0, '127.0.0.1', () => resolve(next)); });
    const addr = continueServer.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP continue server address');
    continueUrl = `http://127.0.0.1:${addr.port}/api/continue`;
  } else {
    // Continuer keeps the fixture's proven registration shape (continueParkedDurableRun with
    // the harness recovery ports); registerAgentContinueRoute's own registration is exercised
    // in-process by envResumePark.test.ts and sessionDomainHandler.envResume.test.ts. The
    // production session-return ENTRY below is what this child is under test for.
    registerEnvResumeContinuer(async () => fixture.continueRun(), () => () => { probeCalls++; return Promise.resolve(probeState); });
  }
  if (continuingCrash) {
    const [
      { runStartupMaintenance }, { hydrateApprovalGatesAtBoot }, { PendingApprovalRepository },
      { MemoryRepository }, { PermissionDecisionRepository }, { ToolExecutionEventRepository },
    ] = await Promise.all([
      import('../../src/host/services/core/database/startupMaintenance'),
      import('../../src/host/agent/parkedApprovalHydration'),
      import('../../src/host/services/core/repositories/PendingApprovalRepository'),
      import('../../src/host/services/core/repositories/MemoryRepository'),
      import('../../src/host/services/core/repositories/PermissionDecisionRepository'),
      import('../../src/host/services/core/repositories/ToolExecutionEventRepository'),
    ]);
    const approvals = new PendingApprovalRepository(fixture.db);
    runStartupMaintenance({
      db: fixture.db, sessionRepo: fixture.sessions, pendingApprovalRepo: approvals,
      memoryRepo: new MemoryRepository(fixture.db),
      permissionDecisionRepo: new PermissionDecisionRepository(fixture.db),
      toolExecutionEventRepo: new ToolExecutionEventRepository(fixture.db),
      logger: createLogger('EnvResumeFixture'), step: () => {},
    });
    console.log('BOOT_SESSION', JSON.stringify({ status: fixture.sessions.getSession('env-session')?.status }));
    console.log('BOOT_APPROVALS', JSON.stringify(hydrateApprovalGatesAtBoot(approvals, Date.now(), {
      durableRunRepository: fixture.repository,
      loadSessionMessages: () => fixture.messages(),
      resolveWorkingDirectory: () => workspace,
      resolveSessionOriginKind: () => null,
    })));
    console.log('BOOT_ENVELOPE', JSON.stringify(await fixture.repository.get('env-run')));
  }
  const plans = await fixture.registry.recoverDurable(Date.now() + 120_001);
  const dispatcher = new DurableRecoveryDispatcher({
    onBackgroundResult: (results) => console.log('STARTUP_BACKGROUND_RESULT', JSON.stringify(results)),
  });
  let recoveredAutomatically = 0;
  const native = new NativeRecoveryHost(fixture.registry, fixture.ports).createHandler();
  dispatcher.registerEngineHandler({ ...native, recover: async (...args) => { recoveredAutomatically++; return native.recover(...args); } });
  console.log('STARTUP_DISPATCH', JSON.stringify(await dispatcher.dispatch(plans, Date.now() + 120_001)));
  await sleep(1_100);
  console.log('STARTUP_PARK', JSON.stringify(await fixture.repository.get('env-run')));
  console.log('STARTUP_AUTO_CONTINUES', fixture.counts().resumes, 'RECOVERY_HANDLER_CALLS', recoveredAutomatically);
  const startupStayedParked = fixture.counts().resumes === 0 && recoveredAutomatically === 0 && plans.length === 1 && plans[0].resumeBlocked;
  if (toolRecover) {
    if (fixture.counts().resumes !== 0) throw new Error('startup resumed the settled tool turn');
  } else if (!continuingCrash && !startupStayedParked) throw new Error('startup automatically continued');
  const userMessageCount = () => fixture.messages().filter((message) => message.role === 'user').length;

  if (mode === 'recover-noentry') {
    await sleep(2_600); // > 2x ENV_RESUME_POLL_INTERVAL_MS with a green probe registered
    console.log('AFTER_NOENTRY', JSON.stringify(await fixture.repository.get('env-run')));
    if (probeCalls !== 0 || fixture.counts().resumes !== 0) throw new Error('noentry case polled or continued');
    if ((await fixture.repository.get('env-run'))?.status !== 'waiting') throw new Error('noentry case left waiting');
  } else if (toolRecover) {
    await returnViaRest(fixture, workspace);
    await sleep(5_000);
    const envelope = await fixture.repository.get('env-run');
    console.log('AFTER_TOOL', JSON.stringify(envelope));
    console.log('MAIL_DRAFT', mailDraftLine(fixture));
    console.log('SESSION', JSON.stringify({ status: fixture.sessions.getSession('env-session')?.status }));
    if (waiterLines.some((line) => line.includes('armed on session return'))) throw new Error('settled tool turn armed an environment continue');
    const draft = JSON.parse(mailDraftLine(fixture)) as { saves: number; saved: number };
    if (draft.saves !== 1 || draft.saved !== 0 || fixture.counts().resumes !== 0) throw new Error('settled tool turn issued another draft');
  } else {
    if (mode === 'recover-domain' || mode === 'recover-mail-model-domain' || mode === 'recover-calendar-timeout') await returnViaDomain(workspace, fixture.messages());
    else await returnViaRest(fixture, workspace);
    if (mode === 'recover-repeat') { await returnViaRest(fixture, workspace); await returnViaRest(fixture, workspace); }

    if (mode === 'recover-calendar-fail' || mode === 'recover-calendar-timeout') {
      const expectedReason = mode === 'recover-calendar-timeout' ? 'timeout' : 'failed';
      const fallbackEnvelope = await waitFor(async () => {
        const env = await fixture.repository.get('env-run');
        const fb = env?.envBlocked && 'autoRecoveryFallback' in env.envBlocked ? env.envBlocked.autoRecoveryFallback : undefined;
        return env?.status === 'waiting' && fb?.reason === expectedReason ? env : undefined;
      }, 15_000);
      if (!fallbackEnvelope) throw new Error(`expected calendar ${expectedReason} fallback envelope`);
      const { mapDurableRunView, projectDurableRunToSessionPayload } = await import('../../src/host/app/durableRunReadService');
      const projected = projectDurableRunToSessionPayload({ ...mapDurableRunView('session_replay', fallbackEnvelope), continuable: true });
      console.log('AFTER_CALENDAR_FALLBACK', JSON.stringify({ envelope: fallbackEnvelope, projected }));
      if (projected.status !== 'interrupted' || !projected.durableResume?.canContinue) {
        throw new Error(`unexpected fallback projection: ${JSON.stringify(projected)}`);
      }
      if (mode === 'recover-calendar-timeout') {
        releaseCalendarDelayed?.({ ok: true, output: 'stale delayed appointment' });
        await sleep(150);
        const afterDelayed = await fixture.repository.get('env-run');
        console.log('AFTER_DELAYED_COMPLETION', JSON.stringify({ status: afterDelayed?.status, resumes: fixture.counts().resumes, toolMessages: fixture.messages().filter((m) => m.role === 'tool').length }));
        if (afterDelayed?.status !== 'waiting' || fixture.counts().resumes !== 0 || fixture.messages().some((m) => m.role === 'tool')) {
          throw new Error('delayed completion settled a timed-out attempt');
        }
      }
      // Stale runId must be rejected with HTTP 409.
      const staleRes = await fetch(continueUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'env-session', expectedRunId: 'stale-run' }),
      });
      console.log('STALE_RETRY_HTTP', staleRes.status);
      if (staleRes.status !== 409) throw new Error(`expected 409 for stale runId, got ${staleRes.status}`);

      // Trigger real HTTP POST /api/continue with expectedRunId (and exercise duplicate click on timeout mode).
      const retryPromise = fetch(continueUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'env-session', expectedRunId: 'env-run' }),
      });
      if (mode === 'recover-calendar-timeout') {
        await waitFor(() => (releaseCalendarRetry ? true : undefined), 5_000);
        const dupRes = await fetch(continueUrl, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'env-session', expectedRunId: 'env-run' }),
        });
        const dupJson = await dupRes.json() as { success?: boolean; data?: { alreadyContinuing?: boolean } };
        console.log('DUPLICATE_RETRY_HTTP', JSON.stringify({ status: dupRes.status, ...dupJson }));
        if (dupRes.status !== 200 || dupJson.data?.alreadyContinuing !== true) {
          throw new Error(`expected duplicate retry to be fenced as alreadyContinuing: ${JSON.stringify(dupJson)}`);
        }
        releaseCalendarRetry?.({ ok: true, output: '- [Project] Project handover' });
      }
      const retryRes = await retryPromise;
      const retryJson = await retryRes.json();
      console.log('RETRY_HTTP', JSON.stringify({ status: retryRes.status, body: retryJson }));
      if (retryRes.status !== 200) throw new Error(`Retry HTTP failed: ${retryRes.status} ${JSON.stringify(retryJson)}`);
      await waitFor(async () => ((await fixture.repository.get('env-run'))?.status === 'completed' ? true : undefined), 10_000);
      const completedEnv = await fixture.repository.get('env-run');
      console.log('AFTER_CALENDAR_RETRY', JSON.stringify(completedEnv));
      if (completedEnv?.status !== 'completed' || fixture.counts().resumes !== 1 || userMessageCount() !== 1) {
        throw new Error('calendar retry did not complete same run once');
      }
    } else if (mode === 'recover-timeout') {
      const warnLine = await waitFor(() => waiterLines.find((line) => line.includes('WARN') && line.includes('timeout')), 8_000);
      console.log('TIMEOUT_WAITER_LOG', warnLine ?? 'MISSING');
      if (!warnLine || !warnLine.includes('env-run') || !warnLine.includes('env-session')) throw new Error('timeout warn line missing run/session');
      console.log('AFTER_TIMEOUT', JSON.stringify(await fixture.repository.get('env-run')));
      if (fixture.counts().resumes !== 0 || (await fixture.repository.get('env-run'))?.status !== 'waiting') throw new Error('timeout case continued or left waiting');
      fixture.green(); probeState = 'green';
      await fixture.continueRun(); // manual Continue must still work
      await waitFor(async () => ((await fixture.repository.get('env-run'))?.status === 'completed' ? true : undefined), 10_000);
      console.log('AFTER_MANUAL', JSON.stringify(await fixture.repository.get('env-run')));
      if ((await fixture.repository.get('env-run'))?.status !== 'completed') throw new Error('manual continue after timeout failed');
    } else {
      if (mode !== 'recover-mail-granted' && mode !== 'recover-calendar-green' && !modelRecover) { // the grant is already in place there: the first probe tick resumes
        await sleep(mode === 'recover-repeat' ? 2_300 : 1_300); // red poll ticks before the environment is fixed
        if (probeCalls < 1) throw new Error('probe never polled while red');
        if ((await fixture.repository.get('env-run'))?.status !== 'waiting') throw new Error('run continued before green');
      }
      if (mode === 'recover-repeat') {
        if (probeCalls < 2 || probeCalls > 3) throw new Error(`repeat case poll count ${probeCalls} is not single-loop ticks`);
        if (waiterLines.filter((line) => line.includes('armed on session return')).length !== 1) throw new Error('repeat case armed more than one loop');
      }
      fixture.green(); probeState = 'green';
      await waitFor(async () => ((await fixture.repository.get('env-run'))?.status === 'completed' ? true : undefined), 15_000);
      const envelope = await fixture.repository.get('env-run');
      console.log('AFTER_GREEN', JSON.stringify(envelope));
      if (mail) {
        const results = fixture.messages().filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []);
        const saves = results.filter((result) => result.success && result.toolCallId === 'env-call-2').length;
        console.log('MAIL_DRAFT', JSON.stringify({ ...fixture.mailSaved(), saves, parkedResult: results.find((result) => result.toolCallId === 'env-call')?.error }));
        console.log('APPROVAL_CARDS', JSON.stringify(fixture.approvalCards()));
        console.log('APPROVAL_CARD_DETAILS', JSON.stringify(fixture.approvalCardDetails()));
        if (continuingCrash) {
          console.log('AFTER_RETURN', JSON.stringify({
            sessionStatus: fixture.sessions.getSession('env-session')?.status, runStatus: envelope?.status,
            userMessages: userMessageCount(), probeCalls, armLogs: waiterLines.length,
            subjects: fixture.mailSubjects(), seenRuns: fixture.db.prepare('SELECT run_id FROM durable_runs').pluck().all(),
          }));
          fixture.dump();
          if (!startupStayedParked) throw new Error('startup did not leave the environment continuation parked for session return');
        }
        if (saves !== 1 || fixture.mailSaved().saved !== 1) throw new Error('expected exactly one saved draft');
        if (modelRecover) {
          const sessionStatus = fixture.sessions.getSession('env-session')?.status;
          console.log('SESSION', JSON.stringify({ status: sessionStatus }));
          if (sessionStatus !== 'idle') throw new Error(`session status ${sessionStatus}`);
          if (envelope?.interruptCause === 'env_blocked') throw new Error('completed run still env_blocked');
        }
      }
      if (envelope?.status !== 'completed' || fixture.counts().resumes !== 1) throw new Error('green did not continue same run exactly once');
      if (userMessageCount() !== 1) throw new Error(`expected exactly one user message, saw ${userMessageCount()}`);
      if (mode === 'recover-write') {
        // Restart semantics: this process only sees the continue side, so the write tool
        // not re-executing means zero executions here and exactly one begin row in SQLite.
        const begins = (fixture.db.prepare("SELECT COUNT(*) AS c FROM tool_execution_events WHERE phase='begin'").get() as { c: number }).c;
        console.log('TOOL_BEGINS', begins);
        if (fixture.counts().executions !== 0 || begins !== 1) throw new Error('sideEffect tool re-executed');
        const tool = fixture.messages().find((message) => message.role === 'tool');
        if (tool?.toolResults?.[0]?.toolCallId !== 'env-call' || !tool.toolResults?.[0]?.error?.includes('interrupted:')) throw new Error('model did not receive an interrupted result for the same call');
      }
    }
  }

  console.log('PROBE_CALLS', probeCalls);
  for (const line of waiterLines) console.log('WAITER_LOG', line);
  if (!continuingCrash) fixture.dump();
  continueServer?.close();
  await dispatcher.shutdown(); fixture.close();
  // Some imported application services own lazy timers; this fixture owns the process.
  process.exit(0);
}
