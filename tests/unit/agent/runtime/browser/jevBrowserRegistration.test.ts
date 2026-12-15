import { afterEach, describe, expect, it, vi } from 'vitest';
import { answers, button, context, FakeHost, runLoop, snapshot, stubSystemOne } from './jevBrowserTestKit';

const fields = [
  ['Attendee name', 'Alex Chen'],
  ['Email address', 'alex.chen@example.test'],
  ['Workshop preference', 'Design Systems'],
];
const phrase = 'Registration complete';
const task = 'Fill the form and submit until "Registration complete" appears';
const assertions = [
  ...fields.map(([name, needle]) => ({ kind: 'form_value_equals', name, needle })),
  { kind: 'element_text_includes', needle: phrase },
];

async function register(fault = '') {
  const pages = fields.map(([label], index) => {
    const input = { ...button('tref_entry', label), tag: 'input', text: '', ariaLabel: null };
    const page = snapshot('Workshop Registration', [
      input, button('tref_go', index === 2 ? 'Complete registration' : 'Next', 60),
    ]);
    page.extras[0].inputName = 'value';
    return page;
  });
  const final = snapshot('Workshop Registration', []);
  final.snapshot.headings.push({ level: 2, text: fault === 'unfinished' ? 'Review' : phrase });
  const host = new FakeHost([snapshot('Loading', []), ...pages, final]);
  const wait = vi.spyOn(host, 'waitForLoad').mockImplementation(async () => {
    host.pages.shift();
    return 'loading';
  });
  const logger = { warn: vi.fn() };
  host.typeTargetRef = async (ref, text) => {
    host.types.push({ id: ref.refId, text });
    host.formValues = { value: text };
    if (host.types.length === 2) {
      if (fault === 'wrong') host.formValues.value = text.toUpperCase();
      if (fault === 'unread') host.formValues = { other: text };
    }
  };
  host.clickTargetRef = async (ref, onNavigation) => {
    host.clicks.push(ref.name ?? '');
    host.pages.shift();
    host.formValues = {};
    if (host.pages[0] === final) {
      host.visibleText = [final.snapshot.headings[1].text, ...fields.flat()].join('\n');
      if (fault === 'no navigation') return;
      if (fault === 'echo') host.visibleText = host.visibleText.replace(fields[1][1], 'changed@example.test');
    }
    onNavigation?.(host.pages[0] === final && fault === 'help' ? 'other' : 'submitted');
    return 'navigated';
  };
  const model = stubSystemOne(() => host.clicks.length === parseInt(fault, 10)
    ? answers({ opConf: 0.1 })
    : host.types.length === host.clicks.length
    ? answers({ operation: 'type', target: 'tref_entry' })
    : answers());
  const ctx = { ...context(), logger };
  const result = await runLoop(host, model, { task, assertions }, ctx, {
    quickType: async () => fields[host.types.length][1],
  });
  expect(wait).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledWith('browser jev empty first capture', {
    readyState: 'loading', url: host.url, interactiveCount: 0,
  });
  if (Number(fault)) return { host, result };
  expect(host.types.map(type => type.text)).toEqual(fields.map(field => field[1]));
  expect(host.clicks).toEqual(['Next', 'Next', 'Complete registration']);
  return { host, result };
}

describe('Browser goal registration on one URL', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('recaptures before scrolling and verifies three submitted readbacks plus a static heading', async () => {
    const { host, result } = await register();
    expect(result.status).toBe('done_verified');
    expect(result.output).toContain('Do not submit again');
    expect(host.scrolls).toEqual([]);
    expect(result.metadata?.steps).toBe(6);
  });

  it.each(['unread', 'wrong', 'no navigation', 'unfinished'])('does not certify %s', async fault => {
    const { result } = await register(fault);
    expect(result.status).toBe('fallback');
    expect(result.reason).toBe('no_candidates');
  });

  it.each(['echo', 'help'])('rejects conflicting receipt or unrelated navigation: %s', async fault => {
    const { result } = await register(fault);
    expect(result.status).toBe('fallback');
    expect(result.reason).toBe('no_candidates');
  });

  it.each([1, 2])('reports observed progress after %i submits without claiming completion', async count => {
    const { result, host } = await register(String(count));
    expect(host.clicks).toHaveLength(count);
    expect(result.reason).toBe('low_confidence');
    expect(result.output).toContain(`${count} field`);
    expect(result.output).toContain('Do not repeat');
    expect(result.output).not.toMatch(/low_confidence|fallback|Jev/);
  });

  it('extracts task checks after all overrides drop and matches title copy', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const final = snapshot(phrase, []);
      final.snapshot.headings = [];
      const host = new FakeHost([snapshot('Start', [button('tref_go', 'Go')]), final]);
      host.clickTargetRef = async () => { host.pages.shift(); return 'navigated'; };
      const result = await runLoop(host, stubSystemOne(() => answers()), {
        task, assertions: [{ type: 'text_visible', text: phrase }],
      });
      expect(result.status).toBe('done_verified');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropped all 1 assertions'));
    } finally {
      warn.mockRestore();
    }
  });
});
