import { describe, expect, it, vi } from 'vitest';
import { extractJevAssertions } from '../../../../../src/host/agent/runtime/browser/jevBrowserAssertions';
import { answers, button, FakeHost, runLoop, snapshot, stubSystemOne } from './jevBrowserTestKit';

async function checkTask(task: string, expectedUrl: string, needles = [expectedUrl]) {
  const host = new FakeHost([snapshot('Form', [button('tref_go', 'Next')])]);
  const nav = vi.spyOn(host, 'navigate');
  const systemOne = stubSystemOne(() => answers({ operation: 'stop', target: 'no_target', done: 1 }));
  await runLoop(host, systemOne, {
    task,
    assertions: [{ id: 'a1', kind: 'element_text_includes', needle: 'Never happens' }],
  });
  expect(nav).toHaveBeenCalledWith(expectedUrl);
  expect(extractJevAssertions(task).filter(a => a.kind === 'url_includes').map(a => a.needle))
    .toEqual(needles);
}

describe('Jev browser task URLs', () => {
  it('navigates to http://127.0.0.1:9/r/1/register/1 without the sentence period', async () => {
    await checkTask('Complete the form at http://127.0.0.1:9/r/1/register/1. Step 1: enter name',
      'http://127.0.0.1:9/r/1/register/1');
  });

  it.each(['。', '，然后填写', '；', '：', '！', '？', '、', '）', '》', '」', ')', ',', '?', '!', ';', ':', '.,;:!?'])(
    'ends the URL before %s', async suffix => {
      await checkTask(`打开 https://docs.example/form${suffix}`, 'https://docs.example/form');
    },
  );

  it.each(['v1.2/guide.html', 'file.tar.gz'])('keeps dots in %s', async path => {
    const url = `https://docs.example/${path}`;
    await checkTask(`Open ${url}.`, url);
  });

  it.each([
    ['<https://example.test/release.>', 'https://example.test/release.'],
    ['<https://example.test/report(v2)>.', 'https://example.test/report(v2)'],
  ])('keeps everything inside angle brackets in %s', async (text, url) => {
    await checkTask(`See ${text} and continue`, url);
  });

  it.each([
    ['https://example.test/report(v2)', 'https://example.test/report(v2)'],
    ['https://example.test/report(v2).', 'https://example.test/report(v2)'],
    ['https://example.test/wiki/Foo_(bar)_baz.', 'https://example.test/wiki/Foo_(bar)_baz'],
    ['(see https://example.test/form).', 'https://example.test/form'],
    ['[form](https://example.test/form)', 'https://example.test/form'],
    ['请打开(https://example.test/form)填写表单', 'https://example.test/form'],
  ])('keeps balanced parentheses and cuts an unbalanced ) in %s', async (text, url) => {
    await checkTask(`Open ${text} now`, url);
  });

  it('ends the URL after a balanced ) followed by Chinese text', async () => {
    const url = 'https://zh.wikipedia.org/wiki/C_(programming_language)';
    await checkTask(`参考 ${url}这页即可`, url);
  });

  it('rescans the text cut at an unbalanced ) for the next URL', async () => {
    await checkTask('Open [a](https://a.example/x)[b](https://b.example/y) now', 'https://a.example/x',
      ['https://a.example/x', 'https://b.example/y']);
  });

  it('keeps query and fragment for navigation and omits both from the needle', async () => {
    const url = 'https://docs.example/item?id=42#details';
    await checkTask(`Open ${url}.`, url, ['https://docs.example/item']);
  });
});
