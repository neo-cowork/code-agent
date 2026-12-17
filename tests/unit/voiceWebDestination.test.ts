import { expect, it, vi } from 'vitest';
import { extractEarlyFirstStepCandidates as extract } from '../../src/host/services/voice/voiceEarlyFirstStepJev';
import { explicitVoiceWebOpen } from '../../src/host/services/voice/voiceWebDestination';

it.each(['com', 'org', 'cn'])('maps spoken domain %s to exactly one HTTPS candidate', suffix => {
  const text = `请打开 example点${suffix}`;
  const url = `https://example.${suffix}`;
  expect(extract(text).map(c => c.action)).toEqual([{ kind: 'navigate', url }]);
  expect(explicitVoiceWebOpen(text)).toBe(url);
});

it('preserves dotted hosts, paths, dictation and apps', () => {
  expect(extract('打开 example.com')[0].action).toEqual({ kind: 'navigate', url: 'https://example.com' });
  expect(extract('打开 https://docs.example.org/a点com').map(c => c.action))
    .toEqual([{ kind: 'navigate', url: 'https://docs.example.org/a点com' }]);
  expect(extract('三点开会')).toEqual([]);
  expect(extract('打开点评').map(c => c.action)).toEqual([{ kind: 'open_application', targetApp: '点评' }]);
  expect(extract('打开 example点org 或者 example点cn').map(c => c.action.kind)).toEqual(['navigate', 'navigate']);
});

it.each(['example点c', 'example点comx', 'example点com.cnx', 'example点org-1', 'a@example点cn',
  '-example点org', 'example点com点', 'example点com:123', 'example点com_'])('rejects incomplete or embedded host %s', target => {
  expect(extract(target).filter(c => c.action.kind === 'navigate')).toEqual([]);
  expect(explicitVoiceWebOpen('打开' + target)).toBeUndefined();
});

it('requires a fresh kept page owned by the same successful managed run', async () => {
  const { resolveVoiceWorkOutcome } = await import('../../src/host/services/voice/voiceWorkEvidence');
  const { getKeptBrowserRegistry } = await import('../../src/host/services/surfaceExecution/keptBrowserRegistry');
  const { managedBrowserServiceKey } = await import('../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter');
  const surface = { conversationId: 'voice-test', agentId: 'primary', runId: 'open-1' };
  const request = {
    title: '打开 example.com', shortName: '打开网页', origin: 'host_routed' as const,
    prompt: '用托管浏览器打开 https://example.com，保留页面供我查看。', laneKey: 'web:1', submissionKey: 'open:1',
  };
  const receipt = {
    toolCallId: 'keep', success: true, metadata: {
      engine: 'managed', action: 'keep_result_page', surfaceExecutionSessionV1: surface,
    },
  };
  const page = {
    ...surface, url: 'https://example.com/', title: 'Example Domain', keptAt: 200,
    serviceKey: managedBrowserServiceKey(surface), reason: 'keep_result_page' as const, state: 'kept' as const,
  };
  const alive = vi.spyOn(getKeptBrowserRegistry(), 'getAlive').mockReturnValue(page);
  try {
    const outcome = (start: number, success = true) =>
      resolveVoiceWorkOutcome(surface.conversationId, start, request, [{ ...receipt, success }]);
    expect(await outcome(100)).toBe('done');
    expect(await outcome(201)).toBe('unverified');
    expect(await outcome(100, false)).toBe('unverified');
    alive.mockReturnValueOnce({ ...page, serviceKey: 'other' });
    expect(await outcome(100)).toBe('unverified');
    alive.mockReturnValueOnce({ ...page, url: 'https://example.org/' });
    expect(await outcome(100)).toBe('unverified');
    alive.mockReturnValueOnce(null);
    expect(await outcome(100)).toBe('unverified');
  } finally {
    alive.mockRestore();
  }
});
