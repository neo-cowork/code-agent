import { expect, it, vi } from 'vitest';
import type { VoiceEvent } from '../../src/shared/contract/voice';
import type { JevAnswers, JevQuestionSpec } from '../../src/shared/constants/jevQuestions';

interface Harness {
  logs: Array<{ msg: string }>;
  toolCalls: Array<{ toolName: string; params: Record<string, unknown>; endedAt: number }>;
  jevResponder: null | ((state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => Promise<JevAnswers>);
  speakerVerdicts: Map<string, 'match' | 'mismatch' | 'unknown'>;
  jevRouteAvailable: boolean;
}

const measured = [
  [352, '请'], [434, '请。'], [1088, '请打开'], [1104, '请打开稳'],
  [1117, '请打开稳。'], [1743, '请打开文本'], [1825, '请打开文本编辑'], [1851, '请打开文本编辑。'],
] as const;
const web = [[1104, '请打开 example点'], [1117, '请打开 example点com']] as const;
const final = '请打开文本编辑。等等，先别别打。';

export function registerEarlyPartialReplayCases(
  h: Harness,
  start: () => Promise<{ onEvent: (event: VoiceEvent) => void }>,
  grant: (name: string) => void,
) {
  async function replay(delay: number, acceptFirst = false) {
    grant('TextEdit');
    grant('Calculator');
    const { onEvent } = await start();
    const candidateId = 'replay';
    const epoch = Date.now();
    const time = () => Date.now() - epoch;
    const at = (ms: number) => vi.advanceTimersByTimeAsync(ms - time());
    const judged: Array<{ text: string; start: number; verdict: string; end?: number }> = [];
    let active = 0;
    let peak = 0;
    h.jevResponder = async (state, questions): Promise<JevAnswers> => {
      if ('speech_kind' in questions) return { speech_kind: { choice: 'to_assistant', confidence: 0.95 } };
      const [[key, target]] = Object.entries(state.candidates as Record<string, { label: string; kind: string }>);
      const navigate = target.kind === 'navigate';
      const accept = navigate || target.label === '文本编辑' || acceptFirst;
      const row: (typeof judged)[number] = { text: String(state.utterance_text), start: time(), verdict: accept ? 'accept' : 'kind_defer' };
      judged.push(row);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, delay));
      active--;
      row.end = time();
      return {
        early_first_step_kind: { choice: accept ? (navigate ? 'navigate_url' : 'open_app') : 'defer', confidence: accept ? 0.94 : 0.7 },
        early_first_step_target: { choice: accept ? key : 'none', confidence: accept ? 0.95 : 0.18 },
        early_first_step_confident: { noul: accept ? 0.93 : 0.29 },
      };
    };
    onEvent({ type: 'speech.started', candidateId });
    const caption = (text: string, done = false) =>
      onEvent({ type: 'user.transcript', candidateId, itemId: 'item', text, done });
    const stop = () => onEvent({ type: 'speech.stopped', candidateId, durationMs: 12608 });
    return { at, time, caption, stop, judged, onEvent, candidateId, peak: () => peak, epoch };
  }

  for (const delay of [300, 900]) {
    for (const captions of [measured, web]) {
      const app = captions === measured;
      it(`partial replay ${app ? 'TextEdit' : 'web'} ${delay}ms`, async () => {
        const r = await replay(delay);
        for (const [ms, text] of captions) {
          await r.at(ms);
          r.caption(text);
        }
        await r.at(12698);
        const stop = r.time();
        r.stop();
        await r.at(13212);
        r.caption(app ? final : web[1][1], true);
        await r.at(13500);
        expect(h.toolCalls).toHaveLength(1);
        expect(h.toolCalls[0]).toMatchObject(app
          ? { toolName: 'mcp__cua-driver__launch_app', params: { name: 'TextEdit' } }
          : { toolName: 'browser_action', params: { action: 'navigate', url: 'https://example.com/' } });
        const ended = h.toolCalls[0].endedAt - r.epoch;
        expect(ended).toBeLessThan(stop);
        const texts = r.judged.map(row => row.text);
        expect(new Set(texts).size).toBe(texts.length);
        expect(r.peak()).toBe(1);
        expect(r.judged[0].verdict).toBe('kind_defer');
        expect(texts.at(-1)).toBe(captions.at(-1)?.[1]);
        expect(h.logs.filter(l => l.msg === 'voice early first step rejected')).toHaveLength(0);
        console.info('partial-trace ' + JSON.stringify({ delay, stop, ended, peak: r.peak(), tool: h.toolCalls[0].toolName,
          captions: captions.map(([ms, text]) => ({ ms, text, judge: r.judged.find(j => j.text === text) ?? null })) }));
      });
    }
  }

  it('partial replay replaces a stale accepted target', async () => {
    const r = await replay(300, true);
    r.caption('Open Calculator');
    await r.at(50);
    r.caption('请打开文本编辑');
    await r.at(1000);
    expect(r.judged.map(j => j.text)).toEqual(['Open Calculator', '请打开文本编辑']);
    expect(h.toolCalls).toMatchObject([{ params: { name: 'TextEdit' } }]);
  });

  it.each(['stop', 'correction', 'mismatch', 'next', 'ambiguous', 'final', 'unavailable', 'same'])(
    'partial replay blocks %s', async reason => {
      const r = await replay(300);
      r.caption('请打开稳');
      await r.at(50);
      r.caption('请打开文本编辑');
      if (reason === 'stop') r.stop();
      if (reason === 'correction') r.caption('请打开文本编辑，等等，先别打开了。');
      if (reason === 'mismatch') h.speakerVerdicts.set(r.candidateId, 'mismatch');
      if (reason === 'next') r.onEvent({ type: 'speech.started', candidateId: 'next' });
      if (reason === 'ambiguous') r.caption('Open Calculator or Notes');
      if (reason === 'final') r.caption('请打开文本编辑', true);
      if (reason === 'unavailable') h.jevRouteAvailable = false;
      if (reason === 'same') r.caption(' 请打开稳 ');
      await r.at(1100);
      expect(r.judged.map(j => j.text)).toEqual(['请打开稳']);
      expect(h.toolCalls).toEqual([]);
      if (reason === 'final') expect(h.logs.filter(l => l.msg === 'voice early first step rejected')).toHaveLength(1);
    },
  );
}
