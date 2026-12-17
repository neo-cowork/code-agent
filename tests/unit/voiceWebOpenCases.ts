import { expect, it, onTestFinished, vi, type Mock } from 'vitest';
import type { VoiceEvent } from '../../src/shared/contract/voice';
import type { JevAnswers, JevQuestionSpec } from '../../src/shared/constants/jevQuestions';
import type { PermissionAskResult } from '../../src/shared/contract';

interface Harness {
  permissionBehavior: 'allow' | 'deny' | 'pending';
  permissionRequests: Array<{ tool: string }>;
  pendingPermissionResolvers: Array<(result: PermissionAskResult) => void>;
  toolCalls: unknown[];
  jevResponder: null | ((state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => Promise<JevAnswers>);
  speakerVerdicts: Map<string, string>;
  startBackgroundTask: Mock;
  upstreamRespond: Mock;
  upstreamInjectItem: Mock;
}

export function registerVoiceWebOpenCases(
  h: Harness,
  start: () => Promise<{
    onEvent: (event: VoiceEvent) => void;
    onToolCall: (call: { callId: string; responseId?: string; name: string; arguments: string; origin?: 'function_call' | 'host_routed' }) => Promise<string>;
  }>,
) {
  // Managed navigation normally needs no card. Force the stricter classifier outcome
  // to exercise the real executor's ask, cancellation and late-answer handling.
  async function requireCard() {
    const permissions = await import('../../src/host/tools/toolPermissionClassification');
    const classify = permissions.resolveToolPermissionClassification;
    vi.spyOn(permissions, 'resolveToolPermissionClassification').mockImplementationOnce(async input => {
      const result = await classify(input);
      return { ...result, decision: 'ask' as const };
    });
  }
  const open = '请打开 example点com';
  async function call(candidateId: string) {
    const { onEvent, onToolCall } = await start();
    onEvent({ type: 'speech.started', candidateId });
    const transcript = (text: string, done: boolean) =>
      onEvent({ type: 'user.transcript', text, done, candidateId, itemId: candidateId });
    return {
      partial: async (text: string) => {
        transcript(text, false);
        await vi.advanceTimersByTimeAsync(200);
      },
      final: async (text: string) => {
        onEvent({ type: 'speech.stopped', candidateId, durationMs: 600 });
        transcript(text, true);
        await vi.advanceTimersByTimeAsync(200);
      },
      delegate: async (prompt: string) => {
        const responseId = `resp-${candidateId}`;
        onEvent({ type: 'response.created', responseId });
        return onToolCall({
          callId: `call-${candidateId}`,
          responseId,
          name: 'delegate_task',
          origin: 'function_call',
          arguments: JSON.stringify({ title: prompt, short_name: 'web', prompt, lane_key: candidateId, submission_key: `sub-${candidateId}` }),
        });
      },
      onEvent,
    };
  }

  it('dispatches canonical final web open before speech with early disabled', async () => {
    process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP = '0';
    const turn = await call('off');
    await turn.partial(open);
    await turn.final(open);
    expect(h.toolCalls).toEqual([]);
    expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(h.startBackgroundTask.mock.calls[0][2]).toBe('用托管浏览器打开 https://example.com，保留页面供我查看。');
    expect(h.startBackgroundTask.mock.calls[0][5].voiceDispatch.origin).toBe('host_routed');
    expect(h.startBackgroundTask).toHaveBeenCalledBefore(h.upstreamRespond);
  });

  async function managedSurface(mode = 'live', url = 'https://example.com/') {
    const runtime = await import('../../src/host/services/surfaceExecution/SurfaceExecutionRuntime');
    const adapters = await import('../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter');
    const { getKeptBrowserRegistry } = await import('../../src/host/services/surfaceExecution/keptBrowserRegistry');
    await import('../../src/host/tools/vision/browserKeepResultPage');
    const registry = getKeptBrowserRegistry();
    const adapter = adapters.getManagedBrowserProviderAdapter();
    const tab = { id: 'one', url, title: 'Example' };
    let marked: ReturnType<typeof registry.getAlive> = null;
    let live: ReturnType<typeof registry.getAlive> = null;
    const endRun = vi.fn(async () => { live = marked; });
    const surface = vi.spyOn(runtime, 'getConfiguredSurfaceExecutionRuntime').mockReturnValue(
      { endRun } as unknown as NonNullable<ReturnType<typeof runtime.getConfiguredSurfaceExecutionRuntime>>,
    );
    const binding = vi.spyOn(adapter, 'getBinding').mockImplementation(identity => ({
      serviceKey: adapters.managedBrowserServiceKey(identity),
      browserService: { listTabs: () => [tab], getLiveActiveTab: async () => tab },
    } as unknown as NonNullable<ReturnType<typeof adapter.getBinding>>));
    const keep = vi.spyOn(adapter, 'markResultPageKept').mockImplementation((identity, target) => {
      if (mode === 'throw') throw new Error('retention failed');
      if (mode === 'refused') return { ok: false, reason: 'unavailable' };
      const serviceKey = adapters.managedBrowserServiceKey(identity);
      marked = { ...target, conversationId: identity.conversationId, keptAt: Date.now(),
        serviceKey: mode === 'foreign' ? 'another-run' : serviceKey, state: 'kept', reason: 'keep_result_page' };
      return { ok: true, serviceKey };
    });
    const alive = vi.spyOn(registry, 'getAlive').mockImplementation(() => live);
    onTestFinished(() => { for (const spy of [surface, binding, keep, alive]) spy.mockRestore(); });
    return { keep, endRun, page: () => live, evict: () => { live = null; } };
  }

  it.each(['live', 'refused', 'foreign', 'evicted', 'throw'])('retains the judged web destination across cumulative updates (%s)', async mode => {
    const surface = await managedSurface(mode);
    const late = Promise.withResolvers<JevAnswers>();
    h.jevResponder = vi.fn(() => late.promise);
    h.permissionBehavior = 'allow';
    const turn = await call('cumulative');
    await turn.partial(open);
    expect(h.jevResponder).toHaveBeenCalledOnce();
    await turn.partial(open + '，我想');
    expect(h.toolCalls).toHaveLength(0);
    late.resolve({
      early_first_step_kind: { choice: 'navigate_url', confidence: 0.99 },
      early_first_step_target: { choice: 'web_1', confidence: 0.99 },
      early_first_step_confident: { noul: 0.99 },
    });
    await vi.advanceTimersByTimeAsync(200);
    await vi.dynamicImportSettled();
    expect(h.toolCalls).toMatchObject([{ params: { action: 'navigate', engine: 'managed', url: 'https://example.com/' } }]);
    expect(surface.keep).toHaveBeenCalledOnce();
    expect(surface.endRun).toHaveBeenCalledOnce();
    if (mode === 'live') expect(surface.page()?.url).toBe('https://example.com/');
    if (mode === 'evicted') surface.evict();
    await turn.final(open + '，我想先看看首页。');
    expect(h.upstreamRespond.mock.calls[0][0]).toContain(mode === 'live' ? 'already open' : '我无法确认网页是否仍然打开。');
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
    expect(h.toolCalls).toHaveLength(1);
  });

  it('reconciles approved managed navigation with the spoken final', async () => {
    await managedSurface();
    await requireCard();
    h.permissionBehavior = 'allow';
    const turn = await call('approved');
    await turn.partial(open);
    expect(h.permissionRequests).toMatchObject([{ tool: 'browser_action' }]);
    expect(h.toolCalls).toMatchObject([{ params: { action: 'navigate', engine: 'managed', url: 'https://example.com/' } }]);
    await turn.final(open + '，我想先看看首页。');
    expect(h.upstreamRespond.mock.calls[0][0]).toContain('already open');
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
    expect(h.toolCalls).toHaveLength(1);
  });

  it.each(['judge', 'pending', 'allow'] as const)('stops Chinese web retraction at %s', async phase => {
    if (phase === 'pending') await requireCard();
    h.permissionBehavior = phase === 'pending' ? 'pending' : 'allow';
    const late = Promise.withResolvers<JevAnswers>();
    if (phase === 'judge') h.jevResponder = vi.fn(() => late.promise);
    const turn = await call(phase);
    const org = '请打开 example点org';
    await turn.partial(org);
    if (phase === 'judge') expect(h.jevResponder).toHaveBeenCalledOnce();
    const pending = [...h.pendingPermissionResolvers];
    if (phase === 'pending') expect(pending).toHaveLength(1);
    expect(h.toolCalls).toHaveLength(phase === 'allow' ? 1 : 0);
    const stop = org + '，等等，还是别开这个网页了';
    await turn.partial(stop);
    await turn.final(stop);
    late.resolve({
      early_first_step_kind: { choice: 'navigate_url', confidence: 0.99 },
      early_first_step_target: { choice: 'web_1', confidence: 0.99 },
      early_first_step_confident: { noul: 0.99 },
    });
    for (const resolve of pending) resolve({ approved: true, approvalSource: 'user' });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.toolCalls).toHaveLength(phase === 'allow' ? 1 : 0);
    if (phase === 'allow') {
      expect(h.upstreamInjectItem.mock.calls.filter(([t]) => String(t).includes('I stopped there.'))).toHaveLength(1);
      expect(h.upstreamRespond).not.toHaveBeenCalled();
    }
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
  });

  it.each(['打开 example点org 或者 example点cn', '别打开 example点org', '打开 example点org，改打开 example点cn',
    '请打开 example点com，帮我总结', '请打开 example点com？', '把打开 example点org 记下来'])('leaves %s to reception', async text => {
    await (await call('other')).final(text);
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
    expect(h.toolCalls).toEqual([]);
  });

  it.each(['deny', 'mismatch', 'unavailable'])('respects %s for a direct web command', async mode => {
    const turn = await call(mode);
    if (mode === 'deny') {
      await requireCard();
      await turn.partial(open);
      expect(h.permissionRequests).toHaveLength(1);
    }
    if (mode === 'mismatch') h.speakerVerdicts.set(mode, 'mismatch');
    if (mode === 'unavailable') turn.onEvent({ type: 'notice', code: 'VOICE_TOOLS_DROPPED', message: 'Unavailable' });
    await turn.final(open);
    expect(h.toolCalls).toEqual([]);
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
  });

  it.each([
    ['麻烦你打开 example点com', 'https://example.com/', '麻烦你打开 https://example.com'],
    ['去 baidu点com', 'https://baidu.com/', '去 https://baidu.com'],
    ['Open example.com', 'https://example.com/', 'Open https://example.com'],
  ])('retains non-explicit early navigation (%s) and deduplicates the matching final delegate', async (spoken, url, delegatePrompt) => {
    const surface = await managedSurface('live', url);
    h.permissionBehavior = 'allow';
    const turn = await call(`non-explicit-${url}`);
    await turn.partial(spoken);
    await vi.dynamicImportSettled();
    expect(h.toolCalls).toMatchObject([{ params: { action: 'navigate', engine: 'managed', url } }]);
    expect(surface.keep).toHaveBeenCalledOnce();
    expect(surface.endRun).toHaveBeenCalledOnce();
    expect(surface.page()?.url).toBe(url);
    await turn.final(spoken);
    const reply = await turn.delegate(delegatePrompt);
    expect(reply).toContain('already open.');
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
    expect(h.toolCalls).toHaveLength(1);
  });

  it.each(['live', 'refused'] as const)('allows follow-up search after early navigation without forbidding navigation (%s)', async mode => {
    const surface = await managedSurface(mode, 'https://baidu.com/');
    h.permissionBehavior = 'allow';
    const turn = await call(`followup-${mode}`);
    await turn.partial('去 baidu点com');
    await vi.dynamicImportSettled();
    await turn.final('去 baidu点com 搜一下天气');
    await turn.delegate('去 https://baidu.com 搜一下天气');
    expect(h.startBackgroundTask).toHaveBeenCalledOnce();
    const systemContext = String(h.startBackgroundTask.mock.calls[0][4]?.turnSystemContext ?? '');
    expect(systemContext).not.toMatch(/Do not repeat navigation|Do not open it again/i);
    expect(surface.keep).toHaveBeenCalledOnce();
  });
}
