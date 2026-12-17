import { expect, it } from 'vitest';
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
