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

const pageTask = 'On this Workshop Registration page (do not navigate away), complete the multi-step registration form in this exact order: 1) Fill the "Attendee name" field with Alex Chen, then click the "Next" button. 2) On the next step, fill the "Email address" field with alex.chen@example.test, then click the "Next" button. 3) On the next step, fill the "Workshop preference" field with Design Systems, then click the "Complete registration" button. 4) Confirm the page now shows "Registration complete". Use only these three values and do not change any other field or click anything outside this registration flow.';
const pageChecks = [
  { kind: 'element_text_includes', needle: phrase },
  { kind: 'url_not_includes', needle: 'login' },
];
const invalidChecks = [{ type: 'text_visible', text: phrase }];
const typeIntoTask = 'On the currently open Workshop Registration page (do not navigate away), complete this multi-step form in order, submitting each step exactly once: 1) On the first step, type "Alex Chen" into the "Attendee name" field, then click the "Next" button once. 2) On the next step, type "alex.chen@example.test" into the "Email address" field, then click the "Next" button once. 3) On the next step, type "Design Systems" into the "Workshop preference" field, then click the "Complete registration" button once. 4) Confirm the page now shows the text "Registration complete". Only type those three values into their matching fields; if a label is not an exact match, use the closest corresponding input on the current step. Do not double-click any button.';
const enterUnquotedTask = 'Complete the form: Step 1: enter Alex Chen into Attendee name and click Next. Step 2: enter alex.chen@example.test into the Email address field, then click Next. Step 3: enter Design Systems into Workshop preference field and click Complete registration. Stop when "Registration complete" is shown.';
const b2PageChecks = [
  { kind: 'element_text_includes', needle: phrase },
  { kind: 'title_includes', needle: 'Workshop Registration' },
];
const inline = (pairs: string[][]) => pairs.map(([label, value]) => `${label}: ${value}`);
const [name, email, workshop] = fields;
const echoCases = [
  { name: '(a) matching then conflicting email echo', lines: inline([name, email, [email[0], 'changed@example.test'], workshop]), status: 'fallback' },
  { name: '(b) conflicting then matching email echo', lines: inline([name, [email[0], 'changed@example.test'], email, workshop]), status: 'fallback' },
  { name: '(c) repeated identical email echo', lines: inline([name, email, email, workshop]), status: 'done_verified' },
  { name: '(d) conflicting second name echo', lines: inline([name, [name[0], 'Sam Lee'], email, workshop]), status: 'fallback' },
  { name: '(e) conflicting second stacked email echo', lines: [...name, ...email, email[0], 'changed@example.test', ...workshop], status: 'fallback' },
  { name: 'conflicting second workshop preference echo', lines: inline([name, email, workshop, [workshop[0], 'Data Science']]), status: 'fallback' },
  { name: 'repeated identical stacked echoes', lines: [...name, ...email, ...email, ...workshop, ...workshop], status: 'done_verified' },
];

async function register(
  fault = '', checks?: Record<string, string>[], goalTask = pageTask, finalLines?: string[], steps = fields,
) {
  const pages = steps.map(([label], index) => {
    const input = { ...button('tref_entry', label), tag: 'input', text: '', ariaLabel: null };
    const page = snapshot('Workshop Registration', [
      input, button('tref_go', index === steps.length - 1 ? 'Complete registration' : 'Next', 60),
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
      host.visibleText = [final.snapshot.headings[1].text, ...(finalLines ?? fields.flat())].join('\n');
      if (fault === 'no navigation') return;
      if (fault === 'wrong type') host.visibleText = host.visibleText.replace(fields[1][1], 'incorrect@example.test');
      if (fault === 'echo') host.visibleText = host.visibleText.replace(fields[1][1], 'changed@example.test');
    }
    onNavigation?.(host.pages[0] === final && fault === 'help' ? 'other' : 'submitted');
    return 'navigated';
  };
  const model = stubSystemOne(() => host.clicks.length === parseInt(fault, 10)
    ? answers({ opConf: 0.1 })
    : host.types.length === host.clicks.length && !(fault === 'skipped' && host.clicks.length === 2)
    ? answers({ operation: 'type', target: 'tref_entry' })
    : answers());
  const ctx = { ...context(), logger };
  const result = await runLoop(host, model, checks ? { task: goalTask, assertions: checks } : { task, assertions }, ctx, {
    quickType: async () => fault === 'wrong type' && host.types.length === 1 ? 'incorrect@example.test' : steps[host.types.length][1],
  });
  expect(wait).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledWith('browser jev empty first capture', {
    readyState: 'loading', url: host.url, interactiveCount: 0,
  });
  if (Number(fault)) return { host, result };
  const expected = steps.map(field => field[1]);
  if (fault === 'wrong type') expected[1] = 'incorrect@example.test';
  if (fault === 'skipped') expected.pop();
  expect(host.types.map(type => type.text)).toEqual(expected);
  expect(host.clicks).toEqual([...steps.slice(1).map(() => 'Next'), 'Complete registration']);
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

  describe.each([
    { label: 'page-only overrides', checks: pageChecks },
    { label: 'all overrides rejected', checks: invalidChecks },
  ])('$label', ({ checks }) => {
    it.each(['unread', 'wrong', 'wrong type', 'skipped', 'no navigation', 'help', 'unfinished'])(
      'requires actual submission and exact readbacks: %s', async fault => {
        const { result } = await register(fault, checks);
        expect(result.status).toBe('fallback');
      },
    );

    it('confirms the complete three-step run', async () => {
      expect((await register('', checks)).result.status).toBe('done_verified');
    });
  });

  describe.each([
    { label: 'r2-retry B2 type-into with page-only title/text overrides', checks: b2PageChecks, goalTask: typeIntoTask },
    { label: 'r2-retry B2 type-into with all overrides rejected', checks: invalidChecks, goalTask: typeIntoTask },
    { label: 'unquoted enter-into with page-only title/text overrides', checks: b2PageChecks, goalTask: enterUnquotedTask },
    { label: 'fill-with with page-only title/text overrides', checks: b2PageChecks, goalTask: pageTask },
  ])('$label', ({ checks, goalTask }) => {
    it.each(['wrong type', 'skipped', 'echo'])('fails closed on %s even when completion page echoes it', async fault => {
      const { result } = await register(fault, checks, goalTask);
      expect(result.status).toBe('fallback');
    });

    it('confirms done_verified when all three requested values match', async () => {
      expect((await register('', checks, goalTask)).result.status).toBe('done_verified');
    });

    it.each(echoCases)('requires every completion echo to match: $name', async ({ lines, status }) => {
      expect((await register('', checks, goalTask, lines)).result.status).toBe(status);
    });

    it.each([
      { value: 'Sam Lee', status: 'fallback' },
      { value: name[1], status: 'done_verified' },
    ])('requires every submitted readback of a requested label to match: second name $value', async ({ value, status }) => {
      const steps = [name, [name[0], value], email, workshop];
      const lines = [...email, ...workshop];
      expect((await register('', checks, goalTask, lines, steps)).result.status).toBe(status);
    });
  });

  it('does not certify a form task after just a Go click', async () => {
    const host = new FakeHost([snapshot('Start', [button('tref_go', 'Go')]), snapshot(phrase, [])]);
    host.clickTargetRef = async () => { host.pages.shift(); return 'navigated'; };
    const result = await runLoop(host, stubSystemOne(() => answers()), { task, assertions: invalidChecks });
    expect(result.status).toBe('fallback');
  });

  it('extracts task checks after all overrides drop and matches title copy', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const final = snapshot(phrase, []);
      final.snapshot.headings = [];
      const host = new FakeHost([snapshot('Start', [button('tref_go', 'Go')]), final]);
      host.clickTargetRef = async () => { host.pages.shift(); return 'navigated'; };
      const result = await runLoop(host, stubSystemOne(() => answers()), {
        task: 'Click Go until the title shows "Registration complete"', assertions: invalidChecks,
      });
      expect(result.status).toBe('done_verified');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropped all 1 assertions'));
    } finally {
      warn.mockRestore();
    }
  });
});
