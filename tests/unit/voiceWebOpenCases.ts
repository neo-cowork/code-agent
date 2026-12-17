import { expect, it, vi, type Mock } from 'vitest';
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

export function registerVoiceWebOpenCases(h: Harness, start: () => Promise<{ onEvent: (event: VoiceEvent) => void }>) {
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
    const { onEvent } = await start();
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

  it('reconciles approved managed navigation with the spoken final', async () => {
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
}
