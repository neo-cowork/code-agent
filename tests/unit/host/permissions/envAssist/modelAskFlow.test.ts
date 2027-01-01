// Evidence class: hermetic-protocol (real SQLite DurableRunRepository, RunRegistry,
// runAiSdkInferenceWithProviderFallback, settleModelEnvBlockedInference, registerEnvAssistHandlers,
// registerAgentContinueRoute / continueParkedDurableRun; mocked AI SDK transport only).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const mockWarn = vi.hoisted(() => vi.fn());
const mockInferenceViaAiSdk = vi.hoisted(() => vi.fn());
const mockAiSdkSupportsProvider = vi.hoisted(() => vi.fn(() => true));
const mockGetApiKey = vi.hoisted(() => vi.fn());
const mockGetSettings = vi.hoisted(() => vi.fn());
const mockHealthGet = vi.hoisted(() => vi.fn());
const mockSessionMessages = vi.hoisted(() => new Map<string, Array<Record<string, unknown>>>());
const mockBroadcastExternal = vi.hoisted(() => vi.fn());

vi.mock('../../../../../src/host/model/adapters/aiSdkAdapter', () => ({
  inferenceViaAiSdk: mockInferenceViaAiSdk,
  aiSdkSupportsProvider: mockAiSdkSupportsProvider,
}));

vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => ({
    getApiKey: mockGetApiKey,
    getSettings: mockGetSettings,
  }),
}));

vi.mock('../../../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({
    getHealth: mockHealthGet,
  }),
}));

vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [...(mockSessionMessages.get(sessionId) ?? [])],
    addMessageToSession: async (sessionId: string, message: Record<string, unknown>) => {
      const list = mockSessionMessages.get(sessionId) ?? [];
      const idx = list.findIndex((m) => m.id === message.id);
      if (idx >= 0) list[idx] = message;
      else list.push(message);
      mockSessionMessages.set(sessionId, list);
    },
    patchSessionMetadata: async () => true,
  }),
}));

vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: mockBroadcastExternal,
}));

vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: mockWarn, error: vi.fn() }),
}));

import { runAiSdkInferenceWithProviderFallback } from '../../../../../src/host/agent/runtime/contextAssembly/inferenceProviderFallback';
import { classifyModelEnvBlocker } from '../../../../../src/host/permissions/envAssist/classify';
import { settleModelEnvBlockedInference } from '../../../../../src/host/agent/runtime/contextAssembly/modelEnvBlockedTurn';
import { clearExhaustedProvidersForRun, pickAvailableModel, resolveRunModelConfig } from '../../../../../src/host/agent/orchestrator/modelConfigResolver';
import { finalizeOrParkDurableRun } from '../../../../../src/host/agent/orchestrator/durableRunTerminal';
import { clearEnvBlockedNote, peekEnvBlockedNote } from '../../../../../src/host/agent/runtime/envBlockedTurn';
import { classifyModelEnvBlockerClass } from '../../../../../src/host/permissions/envAssist/classify';
import { quotaSuspendErrorFor } from '../../../../../src/host/model/providers/retryStrategy';
import { clearQuotaWaitNote, peekQuotaWaitDueAt } from '../../../../../src/host/agent/runtime/contextAssembly/quotaWaitTurn';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../../../src/host/app/applicationRunRegistry';
import { continueParkedDurableRun } from '../../../../../src/host/app/durableRunContinuation';
import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { DurableRunKernel } from '../../../../../src/host/runtime/durableRunKernel';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../../src/host/runtime/envResumeWaiter';
import { type RunRegistry } from '../../../../../src/host/runtime/runRegistry';
import { DurableRunRepository } from '../../../../../src/host/services/core/repositories/DurableRunRepository';
import { getModelSessionState, resetModelSessionState } from '../../../../../src/host/session/modelSessionState';
import { assertRunEnvelope, type RunEnvelope } from '../../../../../src/shared/contract/durableRun';
import type { AgentEvent, Message } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { ModelConfig } from '../../../../../src/shared/contract/model';
import { registerAgentContinueRoute } from '../../../../../src/web/routes/registerAgentContinueRoute';

function makeConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    provider: 'moonshot',
    model: 'kimi-k2.5',
    apiKey: 'moonshot-key',
    temperature: 0.7,
    maxTokens: 4096,
    adaptive: true,
    ...overrides,
  };
}

function makeFakeCtx(input: { sessionId: string; runId: string; config: ModelConfig; events: AgentEvent[] }) {
  let cancelled = false;
  return {
    isCancelled: () => cancelled,
    ctx: {
      runtime: {
        sessionId: input.sessionId,
        runId: input.runId,
        modelConfig: input.config,
        onEvent: (event: AgentEvent) => input.events.push(event),
        control: {
          get isCancelled() { return cancelled; },
          markCancelled: () => { cancelled = true; },
        },
        modelRouter: {
          getModelInfo: () => ({ supportsVision: true, supportsTool: true }),
        },
      },
    } as never,
  };
}

describe('N-ENV-ASSIST-S6 model ask flow (layered production path)', () => {
  let db: Database.Database | undefined;
  let registry: RunRegistry | undefined;
  let workspace = '';
  let envAssistHandler: HandlerFn | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMessages.clear();
    resetModelSessionState();
    mockAiSdkSupportsProvider.mockReturnValue(true);
    mockHealthGet.mockReturnValue({ status: 'healthy' });
    mockGetApiKey.mockImplementation((provider: string) => {
      if (provider === 'moonshot') return 'moonshot-key';
      if (provider === 'deepseek') return 'deepseek-key';
      return null;
    });
    mockGetSettings.mockReturnValue({
      models: {
        default: 'moonshot',
        providers: {
          moonshot: { enabled: true, model: 'kimi-k2.5' },
          deepseek: { enabled: true, model: 'deepseek-flash' },
        },
      },
    });
    vi.spyOn(ipcHost, 'handle').mockImplementation((_ch, fn) => { envAssistHandler = fn; });
  });

  afterEach(() => {
    registerEnvResumeContinuer(null);
    clearEnvResumeWaiter('run-s6');
    clearEnvBlockedNote('run-s6');
    clearQuotaWaitNote('run-s6');
    clearExhaustedProvidersForRun('run-s6');
    resetApplicationRunRegistryForTests();
    registry = undefined;
    db?.close();
    db = undefined;
    if (workspace) rmSync(workspace, { recursive: true, force: true });
    workspace = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function setupDurableHarness(runId = 'run-s6', sessionId = 'session-s6') {
    workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'model-ask-s6-')));
    db = new Database(':memory:');
    const repository = new DurableRunRepository(db);
    repository.migrate();
    resetApplicationRunRegistryForTests();
    registry = getApplicationRunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: repository,
      ownerId: 'native-host',
      processInstanceId: 'proc-s6',
      leaseDurationMs: 120_000,
    }));

    const userMsg: Message = { id: 'msg-user-1', role: 'user', content: 'Summarize notes.txt into 3 bullets in summary.md', timestamp: 100 };
    mockSessionMessages.set(sessionId, [userMsg as unknown as Record<string, unknown>]);

    const handle = await registry.startDurable({
      runId,
      sessionId,
      workspace,
      cwd: workspace,
    }, 1000);
    await registry.checkpointNativeModelOperation({
      runId,
      sourceMessageId: userMsg.id,
      provider: 'moonshot',
      model: 'kimi-k2.5',
      logicalOperationId: 'turn-1',
      phase: 'after_model_dispatch',
      status: 'abandoned',
      now: 1010,
    });
    return { repository, registry, handle, userMsg, runId, sessionId };
  }

  function candidateWait(statusCode: 429 | 503) {
    const blocker = Object.assign(new Error('busy'), { statusCode, headers: { 'retry-after': '120' } });
    const wait = quotaSuspendErrorFor(blocker);
    expect(wait?.waitMs).toBe(120000);
    expect(wait?.failureCategory).toBe(statusCode === 429 ? 'rate_limit' : 'transient_5xx');
    mockGetApiKey.mockReturnValue('test-key');
    mockInferenceViaAiSdk.mockReset()
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockRejectedValueOnce(wait)
      .mockResolvedValueOnce({ type: 'text', content: 'third' });
    const run = () => runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }], [],
      makeConfig({ provider: 'xiaomi', model: 'mimo-v2.5-pro', adaptive: true }),
    );
    return { run, blocker };
  }

  it('AI SDK blocks candidate 429 Retry-After after primary 503', async () => {
    const { run, blocker } = candidateWait(429);
    const outcome = await run().catch(error => error);
    const providers = mockInferenceViaAiSdk.mock.calls.map(call => call[2].provider);
    expect(providers.filter(provider => provider === 'openai')).toHaveLength(0);
    expect(providers).toEqual(['xiaomi', 'zhipu']);
    expect(outcome).toBe(blocker);
    expect(mockWarn).toHaveBeenCalledWith(expect.stringMatching(
      /Cross-provider fallback refused .*consent_required.*zhipu\/.*category=rate_limit/,
    ));
  });

  it('AI SDK skips candidate 503 Retry-After after primary 503', async () => {
    const { run } = candidateWait(503);
    const result = await run();
    expect(mockInferenceViaAiSdk.mock.calls.map(call => call[2].provider)).toEqual(['xiaomi', 'zhipu', 'openai']);
    expect(result.content).toBe('third');
  });

  it.each([
    ['(d) bare 429', false, 429, '429 Too Many Requests', 'rate_limit'],
    ['503 then candidate 402', true, 402, '402 insufficient balance', 'quota'],
    ['503 then candidate usage_limit 429', true, 429, '429 usage limit reached', 'rate_limit'],
    ['503 then candidate bare 429', true, 429, 'request denied', 'rate_limit'],
  ] as const)('AI SDK stops on %s before another provider', async (_, candidate, statusCode, message, category) => {
    const blocker = Object.assign(new Error(message), { statusCode });
    mockGetApiKey.mockReturnValue('test-key');
    mockInferenceViaAiSdk.mockReset();
    if (candidate) mockInferenceViaAiSdk.mockRejectedValueOnce(new Error('503 Service Unavailable'));
    mockInferenceViaAiSdk.mockRejectedValueOnce(blocker).mockResolvedValueOnce({ type: 'text', content: 'unexpected' });

    const outcome = await runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }], [],
      makeConfig({ provider: 'xiaomi', model: 'mimo-v2.5-pro', adaptive: true }),
    ).catch(error => error);
    const providers = mockInferenceViaAiSdk.mock.calls.map(call => call[2].provider);
    mockInferenceViaAiSdk.mockReset();

    expect(providers).toEqual(candidate ? ['xiaomi', 'zhipu'] : ['xiaomi']);
    expect(outcome).toBe(blocker);
    expect(blocker).not.toHaveProperty('modelFallback');
    const provider = candidate ? 'zhipu' : 'xiaomi';
    expect(mockWarn).toHaveBeenCalledWith(expect.stringMatching(
      new RegExp(`Cross-provider fallback refused .*consent_required.*${provider}/.*category=${category}`),
    ));
  });

  it('never switches silently on HTTP 402 or 429 usage_limit even in adaptive mode, while transient 503 keeps fallback', async () => {
    const quota402 = Object.assign(new Error('Moonshot API error: 402 Payment Required - insufficient balance'), { statusCode: 402 });
    mockInferenceViaAiSdk.mockRejectedValueOnce(quota402);

    await expect(runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }],
      [],
      makeConfig({ adaptive: true }),
    )).rejects.toBe(quota402);
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(1);

    mockInferenceViaAiSdk.mockClear();
    const usage429 = Object.assign(new Error('429 usage limit reached'), { statusCode: 429 });
    mockInferenceViaAiSdk.mockRejectedValueOnce(usage429);
    await expect(runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }],
      [],
      makeConfig({ adaptive: true }),
    )).rejects.toBe(usage429);
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(1);

    mockInferenceViaAiSdk.mockClear();
    mockInferenceViaAiSdk
      .mockRejectedValueOnce(new Error('Moonshot API error: 503 service unavailable'))
      .mockResolvedValueOnce({ type: 'text', content: 'ok', usage: { inputTokens: 1, outputTokens: 1 } });
    const transientRes = await runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }],
      [],
      makeConfig({ adaptive: true }),
    );
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(2);
    expect(transientRes.actualProvider).toBe('deepseek');

    mockInferenceViaAiSdk.mockClear();
    mockInferenceViaAiSdk
      .mockRejectedValueOnce(new Error('reasoning loop detected: repetitive reasoning'))
      .mockResolvedValueOnce({ type: 'text', content: 'ok', usage: { inputTokens: 1, outputTokens: 1 } });
    const loopRes = await runAiSdkInferenceWithProviderFallback(
      [{ role: 'user', content: 'Summarize notes.txt' }],
      [],
      makeConfig({ adaptive: true }),
    );
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(2);
    expect(loopRes.actualProvider).toBe('deepseek');
  });

  it.each([
    ['402', 402, '402 insufficient balance', undefined],
    ['billing wait', 402, '402 insufficient balance', 'billing'],
    ['quota wait', 503, 'quota exceeded', 'quota'],
  ] as const)('parks for the actual candidate after network failure then %s', async (_, statusCode, message, category) => {
    const { runId, sessionId } = await setupDurableHarness();
    const config = makeConfig();
    const blocker = Object.assign(new Error(message), { statusCode, ...(category && { retryAfterMs: 120000 }) });
    const wait = quotaSuspendErrorFor(blocker);
    expect(wait?.failureCategory).toBe(category);
    mockInferenceViaAiSdk.mockRejectedValueOnce(new Error('ECONNRESET')).mockRejectedValueOnce(wait ?? blocker);
    const messages = [{ role: 'user' as const, content: 'Summarize notes.txt' }];
    const error = await runAiSdkInferenceWithProviderFallback(messages, [], config).catch(err => err);
    expect(error).toBe(blocker);
    expect(mockInferenceViaAiSdk.mock.calls.map(call => call[2].provider)).toEqual(['moonshot', 'deepseek']);

    const events: AgentEvent[] = [];
    const { ctx } = makeFakeCtx({ sessionId, runId, config, events });
    expect(await settleModelEnvBlockedInference({ ctx, error, failedConfig: config, messages, tools: [] })).toBe(true);
    expect(peekEnvBlockedNote(runId)).toEqual({ class: 'quota_exhausted', target: 'deepseek' });
    expect(events.filter(event => event.type === 'env_assist_notice')).toHaveLength(1);
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(2);
  });

  it('binds quota waits to their original candidate error, never to another 503', () => {
    const quota = Object.assign(new Error('quota exceeded'), { statusCode: 503, retryAfterMs: 120000 });
    const gateway = Object.assign(new Error('service unavailable'), { statusCode: 503, retryAfterMs: 120000 });
    const now = Date.now();
    const wait = quotaSuspendErrorFor(quota, now);
    const transient = quotaSuspendErrorFor(gateway, now);
    if (!wait || !transient) throw new Error('Expected two suspendable waits');
    expect(classifyModelEnvBlockerClass(quota, now, wait)).toBe('quota_exhausted');
    expect(classifyModelEnvBlockerClass(gateway, now, wait)).toBeNull();
    expect(classifyModelEnvBlockerClass(gateway, now, transient)).toBeNull();
    expect(classifyModelEnvBlockerClass(gateway, now)).toBeNull();
  });

  it('parks on 402 without calling fallback, stays parked until user clicks confirm, then switches override and continues same run', async () => {
    vi.useFakeTimers();
    // The notice's updatedAt comes from this clock. A wall-clock epoch can itself contain "402"
    // (e.g. 1797055402500) and trip the no-HTTP-code check below, so start from a fixed instant.
    vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'));
    const { repository, registry: reg, handle, runId, sessionId } = await setupDurableHarness();
    const resumedConfigs: ModelConfig[] = [];
    const resumes = vi.fn(async (sid: string, rid: string) => {
      const cfg = resolveRunModelConfig(
        { getApiKey: mockGetApiKey, getSettings: mockGetSettings } as never,
        mockGetSettings(),
        sid,
      );
      resumedConfigs.push(cfg);
      await reg.terminalDurable(rid, {
        now: Date.now(),
        status: 'completed',
        event: { type: 'run_completed', payload: { sessionId: sid }, recordedAt: Date.now() },
      });
    });
    const fakeRouter = { post: vi.fn() } as never;
    registerAgentContinueRoute(
      fakeRouter,
      reg,
      () => ({ getSessionState: () => ({ status: 'idle' as const }), resumeExistingDurableRun: resumes }) as never,
      async (sid) => (mockSessionMessages.get(sid) ?? []) as unknown as Message[],
    );

    const primaryErr = Object.assign(new Error('HTTP 402 insufficient balance: raw secret body /model /login'), { statusCode: 402 });
    mockInferenceViaAiSdk.mockRejectedValueOnce(primaryErr);

    let thrown: unknown;
    try {
      await runAiSdkInferenceWithProviderFallback(
        [{ role: 'user', content: 'Summarize notes.txt' }],
        [],
        makeConfig({ adaptive: true }),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBe(primaryErr);
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(1);

    const events: AgentEvent[] = [];
    const { ctx, isCancelled } = makeFakeCtx({ sessionId, runId, config: makeConfig({ adaptive: true }), events });
    const settled = await settleModelEnvBlockedInference({
      ctx,
      error: thrown,
      failedConfig: makeConfig({ adaptive: true }),
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      tools: [],
    });
    expect(settled).toBe(true);
    expect(isCancelled()).toBe(true);
    expect(peekEnvBlockedNote(runId)).toEqual({ class: 'quota_exhausted', target: 'moonshot' });

    await finalizeOrParkDurableRun({ registry: reg, runId, handle, sessionId, completed: false, cancelled: true });

    const parkedEnvelope = await repository.get(runId);
    expect(parkedEnvelope).toMatchObject({
      status: 'waiting',
      interruptCause: 'env_blocked',
      envBlocked: { class: 'quota_exhausted', target: 'moonshot' },
    });
    expect(parkedEnvelope?.envBlocked?.toolCallId).toBeUndefined();

    // Exactly one notice persisted + emitted, clean copy params, no raw error body / HTTP code / CLI commands.
    const noticeEvents = events.filter((e) => e.type === 'env_assist_notice');
    expect(noticeEvents).toHaveLength(1);
    const notice = noticeEvents[0].data as EnvAssistNotice;
    expect(notice).toMatchObject({
      class: 'quota_exhausted',
      phase: 'needs_user',
      sentenceKey: 'env.sentence.quotaSwitch',
      sentenceParams: { from: 'Kimi', to: 'DeepSeek' },
      action: {
        kind: 'confirm_model_switch',
        labelKey: 'env.action.confirmModelSwitch',
        payload: { provider: 'deepseek', model: 'deepseek-flash' },
      },
    });
    expect(JSON.stringify(notice)).not.toMatch(/402|raw secret|\/model|\/login/i);

    // Waiting 120s parked proves nothing switches or continues by itself.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(resumes).not.toHaveBeenCalled();
    expect(getModelSessionState().getOverride(sessionId)).toBeNull();
    expect(mockInferenceViaAiSdk).toHaveBeenCalledTimes(1);

    // Register IPC handler and reject forged payloads before accepting the real click.
    registerEnvAssistHandlers({
      available: () => false,
      open: vi.fn(async () => false),
      findNotice: async (id) => {
        const row = (mockSessionMessages.get(sessionId) ?? []).find((m) => m.id === `env-assist:${id}`);
        return (row?.metadata as { envAssist?: EnvAssistNotice } | undefined)?.envAssist;
      },
    });
    const call = (action: string, payload?: unknown) => envAssistHandler!({} as never, { action, payload });

    expect(await call('act', {
      noticeId: notice.id,
      actionKind: 'confirm_model_switch',
      payload: { provider: 'openai', model: 'gpt-5.4-mini' },
    })).toMatchObject({ data: { status: 'rejected' } });
    expect(resumes).not.toHaveBeenCalled();
    expect(getModelSessionState().getOverride(sessionId)).toBeNull();

    // Two clients can send the same click before the resolved notice is broadcast.
    const confirmRequest = {
      noticeId: notice.id,
      actionKind: 'confirm_model_switch',
      payload: { provider: 'deepseek', model: 'deepseek-flash' },
    };
    const [actRes, repeatedActRes] = await Promise.all([call('act', confirmRequest), call('act', confirmRequest)]);
    expect(repeatedActRes).toMatchObject({ data: { status: 'rejected' } });
    expect(actRes).toMatchObject({
      data: {
        status: 'checked',
        notice: {
          id: notice.id,
          phase: 'resolved',
          doneKey: 'env.done.modelSwitch',
          sentenceParams: { from: 'Kimi', to: 'DeepSeek' },
        },
      },
    });
    expect((actRes as { data: { notice?: EnvAssistNotice } }).data.notice?.action).toBeUndefined();

    await vi.waitFor(() => expect(resumes).toHaveBeenCalledTimes(1));
    expect(resumes).toHaveBeenCalledWith(sessionId, runId, expect.any(Array), expect.any(Object), undefined, 'msg-user-1');
    expect(getModelSessionState().getOverride(sessionId)).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-flash',
      adaptive: false,
    });
    expect(resumedConfigs[0]).toMatchObject({ provider: 'deepseek', model: 'deepseek-flash', adaptive: false });
    expect((await repository.get(runId))?.status).toBe('completed');
    // Same user message — no resending.
    expect((mockSessionMessages.get(sessionId) ?? []).filter((m) => m.role === 'user')).toHaveLength(1);
  });

  it('keeps the run manually continuable when continuation fails after clicking confirm', async () => {
    const { repository, registry: reg, handle, runId, sessionId } = await setupDurableHarness();
    let shouldFail = true;
    const resumes = vi.fn(async (sid: string, rid: string) => {
      if (shouldFail) throw new Error('injected resume handoff failure');
      await reg.terminalDurable(rid, {
        now: Date.now(),
        status: 'completed',
        event: { type: 'run_completed', payload: { sessionId: sid }, recordedAt: Date.now() },
      });
    });
    registerAgentContinueRoute(
      { post: vi.fn() } as never,
      reg,
      () => ({ getSessionState: () => ({ status: 'idle' as const }), resumeExistingDurableRun: resumes }) as never,
      async (sid) => (mockSessionMessages.get(sid) ?? []) as unknown as Message[],
    );

    const events: AgentEvent[] = [];
    const { ctx } = makeFakeCtx({ sessionId, runId, config: makeConfig(), events });
    await settleModelEnvBlockedInference({
      ctx,
      error: Object.assign(new Error('402 payment required'), { statusCode: 402 }),
      failedConfig: makeConfig(),
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      tools: [],
    });
    await finalizeOrParkDurableRun({ registry: reg, runId, handle, sessionId, completed: false, cancelled: true });

    const notice = events.find((e) => e.type === 'env_assist_notice')!.data as EnvAssistNotice;
    registerEnvAssistHandlers({
      available: () => false,
      open: vi.fn(async () => false),
      findNotice: async (id) => ((mockSessionMessages.get(sessionId) ?? [])
        .find((m) => m.id === `env-assist:${id}`)?.metadata as { envAssist?: EnvAssistNotice } | undefined)?.envAssist,
    });
    await envAssistHandler!({} as never, {
      action: 'act',
      payload: { noticeId: notice.id, actionKind: 'confirm_model_switch', payload: { provider: 'deepseek', model: 'deepseek-flash' } },
    });

    await vi.waitFor(() => expect(resumes).toHaveBeenCalledTimes(1));
    // Failed continue parked the run back cleanly.
    await vi.waitFor(async () => {
      expect(await repository.get(runId)).toMatchObject({
        status: 'waiting',
        interruptCause: 'env_blocked',
        envBlocked: { class: 'quota_exhausted', target: 'moonshot' },
      });
    });

    // Manual continue still works and finishes the same run with the switched model override intact.
    shouldFail = false;
    await continueParkedDurableRun({
      sessionId,
      runRegistry: reg,
      taskManager: { getSessionState: () => ({ status: 'idle' as const }), resumeExistingDurableRun: resumes },
      getMessages: async (sid) => (mockSessionMessages.get(sid) ?? []) as unknown as Message[],
    });
    expect(resumes).toHaveBeenCalledTimes(2);
    expect((await repository.get(runId))?.status).toBe('completed');
  });

  it('offers only Add a model (open_app_settings) when no candidate is usable or all chain targets are exhausted in this run', async () => {
    const { repository, registry: reg, handle, runId, sessionId } = await setupDurableHarness();
    // Case A: deepseek has no API key
    mockGetApiKey.mockImplementation((provider: string) => (provider === 'moonshot' ? 'moonshot-key' : null));
    const events: AgentEvent[] = [];
    const { ctx } = makeFakeCtx({ sessionId, runId, config: makeConfig(), events });

    const settled = await settleModelEnvBlockedInference({
      ctx,
      error: Object.assign(new Error('402 insufficient balance'), { statusCode: 402 }),
      failedConfig: makeConfig(),
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      tools: [],
    });
    expect(settled).toBe(true);
    await finalizeOrParkDurableRun({ registry: reg, runId, handle, sessionId, completed: false, cancelled: true });

    const notice = events.find((e) => e.type === 'env_assist_notice')!.data as EnvAssistNotice;
    expect(notice).toMatchObject({
      class: 'quota_exhausted',
      phase: 'needs_user',
      sentenceKey: 'env.sentence.quotaNoModel',
      action: {
        kind: 'open_app_settings',
        labelKey: 'env.action.addModel',
        payload: { route: 'settings/models' },
      },
    });
    expect((await repository.get(runId))?.status).toBe('waiting');

    registerEnvAssistHandlers({
      available: () => false,
      open: vi.fn(async () => false),
      findNotice: async (id) => ((mockSessionMessages.get(sessionId) ?? [])
        .find((m) => m.id === `env-assist:${id}`)?.metadata as { envAssist?: EnvAssistNotice } | undefined)?.envAssist,
    });
    expect(await envAssistHandler!({} as never, {
      action: 'act',
      payload: { noticeId: notice.id, actionKind: 'open_app_settings', payload: { route: 'settings/models' } },
    })).toMatchObject({ data: { status: 'opened', notice: { phase: 'resolved', doneKey: 'env.done.modelSettingsOpened' } } });
    expect((await repository.get(runId))?.status).toBe('waiting');
    expect(getModelSessionState().getOverride(sessionId)).toBeNull();

    // Case B: deepseek HAS a key now, and we check pickAvailableModel when moonshot was already marked exhausted in this run.
    mockGetApiKey.mockImplementation(() => 'configured-key');
    const pickedFromDeepseek = pickAvailableModel({
      currentProvider: 'deepseek',
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      configService: { getApiKey: mockGetApiKey, getSettings: mockGetSettings } as never,
      runId,
    });
    // moonshot is exhausted in run-s6, and custom-scnet is unconfigured → no ping-pong and no last-resort pick.
    expect(pickedFromDeepseek).toBeNull();

    // Case C: unhealthy candidate is skipped locally with zero network probes.
    mockHealthGet.mockImplementation((provider: string) => (provider === 'deepseek' ? { status: 'unavailable' } : { status: 'healthy' }));
    const pickedUnhealthy = pickAvailableModel({
      currentProvider: 'moonshot',
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      configService: { getApiKey: mockGetApiKey, getSettings: mockGetSettings } as never,
      runId: 'fresh-run',
    });
    expect(pickedUnhealthy).toBeNull();
    expect(mockInferenceViaAiSdk).not.toHaveBeenCalled();
  });

  it('keeps near resetAt 429 usage_limit on quota_wait and classifies model_capability cleanly', async () => {
    const { runId, sessionId } = await setupDurableHarness();
    const events: AgentEvent[] = [];
    const { ctx } = makeFakeCtx({ sessionId, runId, config: makeConfig(), events });

    // Near resetAt (+5 minutes) → quota_wait, NOT model switch notice.
    const nearIso = new Date(Date.now() + 5 * 60_000).toISOString();
    const nearErr = Object.assign(new Error(`429 已达到 5 小时的使用上限。您的限额将在 ${nearIso} 重置。`), { statusCode: 429 });
    const nearSettled = await settleModelEnvBlockedInference({
      ctx,
      error: nearErr,
      failedConfig: makeConfig(),
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      tools: [],
    });
    expect(nearSettled).toBe(true);
    expect(peekQuotaWaitDueAt(runId)).toBeDefined();
    expect(peekEnvBlockedNote(runId)).toBeUndefined();
    expect(events.filter((e) => e.type === 'env_assist_notice')).toHaveLength(0);
    clearQuotaWaitNote(runId);

    const quotaWithAuthStatus = Object.assign(new Error('Request rejected'), {
      statusCode: 403,
      responseBody: '{"error":{"code":"insufficient_quota"}}',
    });
    expect(classifyModelEnvBlocker({
      error: quotaWithAuthStatus, provider: 'moonshot', sessionId, runId, candidate: null,
    })?.class).toBe('quota_exhausted');

    expect(classifyModelEnvBlocker({
      error: Object.assign(new Error('model_not_allowed'), { statusCode: 403 }),
      provider: 'moonshot', sessionId, runId, candidate: null,
    })?.class).toBe('model_capability');
    expect(classifyModelEnvBlocker({
      error: Object.assign(new Error('invalid_api_key'), { statusCode: 401 }),
      provider: 'moonshot', sessionId, runId, candidate: null,
    })).toBeNull();

    // model_capability error → model_capability notice with confirm_model_switch.
    const capEvents: AgentEvent[] = [];
    const capCtx = makeFakeCtx({ sessionId, runId, config: makeConfig(), events: capEvents });
    const capSettled = await settleModelEnvBlockedInference({
      ctx: capCtx.ctx,
      error: Object.assign(new Error('model_not_allowed: subscription plan does not include access'), { statusCode: 400 }),
      failedConfig: makeConfig(),
      messages: [{ role: 'user', content: 'Summarize notes.txt' }],
      tools: [],
    });
    expect(capSettled).toBe(true);
    expect(peekEnvBlockedNote(runId)).toEqual({ class: 'model_capability', target: 'moonshot' });
    expect(capEvents[0].data).toMatchObject({
      class: 'model_capability',
      phase: 'needs_user',
      sentenceKey: 'env.sentence.capabilitySwitch',
      action: { kind: 'confirm_model_switch', payload: { provider: 'deepseek', model: 'deepseek-flash' } },
    });
  });

  it('assertRunEnvelope accepts model-level envBlocked without toolCallId and still requires it for tool blockers', () => {
    const base: RunEnvelope = {
      schemaVersion: 1,
      runId: 'r-1',
      sessionId: 's-1',
      engine: { kind: 'native' },
      status: 'waiting',
      attempt: 1,
      cursor: { nextEventSeq: 2, checkpointSeq: 1 },
      interruptCause: 'env_blocked',
      envBlocked: { class: 'quota_exhausted', target: 'moonshot' },
      createdAt: 1,
      updatedAt: 2,
    };
    expect(() => assertRunEnvelope(base)).not.toThrow();
    expect(() => assertRunEnvelope({ ...base, envBlocked: { class: 'model_capability', target: 'moonshot' } })).not.toThrow();
    expect(() => assertRunEnvelope({
      ...base,
      envBlocked: { class: 'offline', target: 'network', endpoint: 'https://example.invalid', provider: 'moonshot', deadlineAt: 3 },
    })).not.toThrow();
    for (const invalidBlock of [
      { class: 'offline', target: 'network' },
      { class: 'quota_exhausted', target: 'moonshot', toolCallId: '' },
      { class: 'perm_automation', target: 'mail' },
    ]) {
      const invalidEnvelope = { ...base, envBlocked: invalidBlock } as RunEnvelope;
      expect(() => assertRunEnvelope(invalidEnvelope)).toThrow('Invalid envBlocked metadata');
    }
  });
});
