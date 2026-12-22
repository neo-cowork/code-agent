import type { JevCommitEvidence } from '../../../../../src/host/services/infra/browser/jevSessionCommands';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JevCapturedSnapshot } from '../../../../../src/host/services/infra/browser/jevBrowserSnapshotPrep';
import { answers, button, context, FakeHost, runLoop, snapshot, stubSystemOne } from './jevBrowserTestKit';

// Shaped like the realrun fixture: one URL, a POST + 303 per step, the same input
// name on every step, and a completion page with headings and plain text only.
const URL = 'http://127.0.0.1:18776/register/1';
const TITLE = 'Workshop Registration';
const PHRASE = 'Registration complete';
const FIELDS = [
  ['Attendee name', 'Alex Chen'],
  ['Email address', 'alex.chen@example.test'],
  ['Workshop preference', 'Design Systems'],
] as const;
const TASK = 'Fill Attendee name with Alex Chen and click Next. Fill Email address with alex.chen@example.test and click Next. '
  + 'Fill Workshop preference with Design Systems and click Complete registration. Verify "Registration complete" is shown.';
const FIELD_CHECKS = FIELDS.map(([name, needle]) => ({ kind: 'form_value_equals', name, needle }));
const TEXT_CHECK = { kind: 'element_text_includes', needle: PHRASE };
const PAGE_CHECKS = [TEXT_CHECK, { kind: 'title_includes', needle: TITLE }];
// What the model sent in the 12-14 run: every item lacks `kind`.
const LEGACY_CHECKS = [
  { type: 'text_visible', text: PHRASE },
  ...FIELDS.map(([label, value]) => ({ type: 'field_value', label, value })),
];

interface SiteOptions {
  /** First capture before the form renders (B3). */
  lateFirstScreen?: boolean;
  receipt?: string;
  /** Value the field holds after typing, when it differs from what was typed. */
  readBack?: (step: number, typed: string) => string;
  /** Value quick type generates for a step. */
  generate?: (step: number) => string;
  /** What the browser observed for the submit of a step. */
  commit?: (step: number, value: string) => JevCommitEvidence;
  /** The server accepts an empty value (lenient form). */
  acceptEmpty?: boolean;
  /** Completion heading; defaults to the phrase. */
  finalHeading?: string;
  /** Extra headings on every step page, rendered (visible) or display:none. */
  stepHeadings?: Array<{ text: string; visible: boolean }>;
  /** Step index where the model clicks without typing. */
  skipTyping?: number;
  /** Submit with Enter instead of clicking the button. */
  enter?: boolean;
}

function formPost(value: string): JevCommitEvidence {
  return { leftDocument: true, sent: [{ url: URL, body: new URLSearchParams({ value }).toString() }] };
}

function registrationSite(options: SiteOptions = {}) {
  const host = new FakeHost([]);
  host.url = URL;
  let step = 0;
  let done = false;
  const stored = ['', '', ''];
  const registers: Array<{ value: string; done: boolean }> = [];

  const stepPage = (index: number): JevCapturedSnapshot => {
    const [label] = FIELDS[index];
    const input = { ...button('tref_entry', label, 10), tag: 'input', text: '', ariaLabel: null, selectorHint: '#entry' };
    const submit = button('tref_go', index === 2 ? 'Complete registration' : 'Next', 60);
    const page = snapshot(TITLE, [input, submit], URL);
    page.extras[0] = { inputType: 'text', autocomplete: 'off', accept: null, inputName: 'value', elementId: 'entry' };
    for (const heading of options.stepHeadings ?? []) page.snapshot.headings.push({ level: 2, text: heading.text });
    return page;
  };
  const render = () => {
    if (done) {
      const final = snapshot(TITLE, [], URL);
      const heading = options.finalHeading ?? PHRASE;
      final.snapshot.headings.push({ level: 2, text: heading });
      host.pages = [final];
      host.formValues = {};
      host.visibleText = [TITLE, heading, options.receipt ?? FIELDS.flatMap(([label], index) => [label, stored[index]]).join('\n')].join('\n');
      return;
    }
    host.pages = [stepPage(step)];
    host.formValues = { value: stored[step] };
    const shown = (options.stepHeadings ?? []).filter((heading) => heading.visible).map((heading) => heading.text);
    host.visibleText = [TITLE, ...shown, `Step ${step + 1} of 3`, FIELDS[step][0], step === 2 ? 'Complete registration' : 'Next'].join('\n');
  };
  const submit = (onCommit?: (evidence: JevCommitEvidence) => void) => {
    const submitted = step;
    const value = host.formValues.value ?? '';
    if (value || options.acceptEmpty) {
      stored[step] = value;
      if (step === 2) done = true;
      else step += 1;
    }
    registers.push({ value, done });
    render();
    onCommit?.(options.commit?.(submitted, value) ?? formPost(value));
  };

  if (options.lateFirstScreen) {
    host.pages = [snapshot('', [], URL)];
    host.waitForLoad = async () => {
      render();
      return 'loading';
    };
  } else {
    render();
  }
  host.typeTargetRef = async (ref, text) => {
    host.types.push({ id: ref.refId, text });
    host.formValues = { value: options.readBack?.(step, text) ?? text };
  };
  host.clickTargetRef = async (ref, onCommit) => {
    host.clicks.push(ref.name ?? '');
    submit(onCommit);
    return 'navigated';
  };
  host.pressEnter = async (onCommit) => {
    host.clicks.push('Enter');
    submit(onCommit);
  };

  // Type into an empty field, then submit; the Jev answer is a pure function of the page.
  const model = stubSystemOne(() => {
    const empty = !host.formValues.value;
    if (empty && options.skipTyping !== step) return answers({ operation: 'type', target: 'tref_entry' });
    return options.enter
      ? answers({ operation: 'press_enter', target: 'no_target' })
      : answers({ operation: 'click', target: 'tref_go' });
  });
  const quickType = async () => options.generate?.(step) ?? FIELDS[step][1];
  const run = async (assertions: Array<Record<string, unknown>> | undefined, task = TASK) => {
    const warn = vi.fn();
    const result = await runLoop(host, model, { task, assertions }, { ...context(), logger: { warn } }, { quickType });
    return { result, warn };
  };
  return { host, registers, run };
}

function expectOneRegistration(registers: Array<{ value: string; done: boolean }>) {
  expect(registers.map((event) => event.value)).toEqual(FIELDS.map(([, value]) => value));
  expect(registers.filter((event) => event.done)).toHaveLength(1);
  expect(registers.at(-1)?.done).toBe(true);
}

describe('Browser goal registration through resolveBrowserJevStep', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe.each([
    { name: 'field values + completion text', checks: [...FIELD_CHECKS, TEXT_CHECK] },
    { name: 'page-only checks', checks: PAGE_CHECKS },
  ])('three steps on one URL with $name', ({ checks }) => {
    it('recaptures the late first screen, sends each value once and verifies the control-free completion page', async () => {
      const site = registrationSite({ lateFirstScreen: true });
      const { result, warn } = await site.run(checks);
      expect(result.status).toBe('done_verified');
      expect(warn).toHaveBeenCalledWith('browser jev empty first capture', {
        url: URL, readyState: 'loading', interactiveCount: 0,
      });
      expect(site.host.scrolls).toEqual([]);
      expect(site.host.types.map((typed) => typed.text)).toEqual(FIELDS.map(([, value]) => value));
      expect(site.host.clicks).toEqual(['Next', 'Next', 'Complete registration']);
      expectOneRegistration(site.registers);
      expect(result.metadata?.sentFormData).toBe(true);
      expect(result.metadata?.steps).toBe(6);
      expect(result.output).toContain('Attendee name = Alex Chen; Email address = alex.chen@example.test; Workshop preference = Design Systems');
      expect(result.output).toContain('do not submit it again');
      expect(result.output).not.toMatch(/Jev|done_verified|fallback/);
    });

    it('does not certify a value that never read back, even though the page says Registration complete', async () => {
      const site = registrationSite({ readBack: (step, typed) => (step === 1 ? typed.slice(0, 17) : typed) });
      const { result } = await site.run(checks);
      expect(result.status).not.toBe('done_verified');
      expect(site.registers.at(-1)?.done).toBe(true);
    });

    it('does not certify when no accepted request carried the last value (missing submit evidence)', async () => {
      const site = registrationSite({
        commit: (step, value) => (step === 2 ? { leftDocument: true, sent: [] } : formPost(value)),
      });
      const { result } = await site.run(checks);
      expect(result.status).not.toBe('done_verified');
      expect(site.registers.at(-1)?.done).toBe(true);
    });

    it('does not certify when the page is not completed', async () => {
      const site = registrationSite({ finalHeading: 'Payment required' });
      const { result } = await site.run(checks);
      expect(result.status).not.toBe('done_verified');
    });
  });

  const c3 = [TEXT_CHECK, { kind: 'url_includes', needle: '/register' }];
  const into = 'Type "Alex Chen" into the "Attendee name" field, then click Next. '
    + 'Enter alex.chen@example.test into Email address and click Next. '
    + 'Choose/type "Design Systems" for the "Workshop preference" field, then click Complete registration.';
  describe.each([
    { label: 'Fill', task: TASK, checks: PAGE_CHECKS },
    {
      label: 'quoted field with alternative label',
      task: FIELDS.map(([name, value]) =>
        `Fill the "${name}" field (may be labelled "Other") with exactly: ${value} — then click Next.`).join(' '),
      checks: c3,
    },
    { label: 'numbered Fill with colon', task: FIELDS.map(([name, value], i) =>
      `${i + 1}. Fill the "${name}" field with: ${value}`).join('\n'), checks: c3 },
    { label: 'C3 type/enter into', task: into, checks: c3 },
  ])('$label with page assertions alone', ({ task, checks }) => {
    it('rejects an incorrect generated email accepted and echoed unchanged', async () => {
      const site = registrationSite({ generate: (i) => i === 1 ? 'wrong@example.test' : FIELDS[i][1] });
      const { result } = await site.run(checks, task);
      expect(site.registers[1].value).toBe('wrong@example.test');
      expect(result.status).not.toBe('done_verified');
    });

    it.each([0, 1, 2])('rejects skipped field %i even without a receipt echo', async (skipTyping) => {
      const site = registrationSite({ skipTyping, acceptEmpty: true, receipt: '' });
      const { result } = await site.run(checks, task);
      expect(site.registers.at(-1)?.done).toBe(true);
      expect(result.status).not.toBe('done_verified');
    });

    it('rejects Go straight to completion without submission', async () => {
      const goal = snapshot(TITLE, [], URL);
      goal.snapshot.headings.push({ level: 2, text: PHRASE });
      const host = new FakeHost([snapshot(TITLE, [button('tref_go', 'Go')], URL)]);
      host.url = URL;
      host.clickTargetRef = async () => {
        host.pages = [goal];
        host.visibleText = PHRASE;
        return 'navigated';
      };
      const model = stubSystemOne(() => answers({ target: 'tref_go' }));
      const result = await runLoop(host, model, { task, assertions: checks });
      expect(result.reason).toBe('form_unconfirmed');
    });

    it('permits identical stacked and inline echoes after one registration', async () => {
      const site = registrationSite({ receipt: 'Email address\nalex.chen@example.test\nEmail address: alex.chen@example.test' });
      const { result } = await site.run(checks, task);
      expect(result.status).toBe('done_verified');
      expectOneRegistration(site.registers);
    });
  });

  describe.each([
    { label: 'C3', checks: c3 },
    { label: 'explicit fields', checks: [...FIELD_CHECKS, TEXT_CHECK] },
  ])('$label receipt', ({ checks }) => {
    it.each([
      'Email address\nwrong@example.test',
      'Email address: wrong@example.test\nEmail address\nalex.chen@example.test',
      'Email address: alex.chen@example.test\nEmail address:\nwrong@example.test',
    ])('rejects a conflicting echo %s', async (receipt) => {
      const site = registrationSite({ receipt });
      const { result } = await site.run(checks);
      expect(result.metadata?.sentFormData).toBe(true);
      expectOneRegistration(site.registers);
      expect(result.status).not.toBe('done_verified');
    });
  });

  it('stops with the unconfirmed field named instead of looping or resubmitting', async () => {
    const site = registrationSite({ readBack: (step, typed) => (step === 1 ? typed.slice(0, 17) : typed) });
    const { result } = await site.run(PAGE_CHECKS);
    expect(result.status).toBe('fallback');
    expect(result.reason).toBe('form_unconfirmed');
    expect(result.output).toContain('Email address: did not read back the typed value');
    expect(result.output).toContain('Do not submit again');
    expect(site.registers.filter((event) => event.done)).toHaveLength(1);
  });

  it('names the values already sent when a later step hands back', async () => {
    const site = registrationSite();
    site.host.pressEnter = async () => {
      throw new Error('not used');
    };
    let calls = 0;
    const model = stubSystemOne(() => {
      calls += 1;
      if (calls === 3) return answers({ operation: 'click', opConf: 0.1, target: 'tref_go' });
      return site.host.formValues.value
        ? answers({ operation: 'click', target: 'tref_go' })
        : answers({ operation: 'type', target: 'tref_entry' });
    });
    const result = await runLoop(site.host, model, { task: TASK, assertions: [...FIELD_CHECKS, TEXT_CHECK] }, context(), {
      quickType: async () => FIELDS[site.registers.length][1],
    });
    expect(result.status).toBe('fallback');
    expect(result.reason).toBe('low_confidence');
    expect(result.output).toContain('Already sent by this run: Attendee name = Alex Chen');
    expect(result.output).toContain('Do not send these again');
    expect(result.output).not.toMatch(/low_confidence|fallback|Jev/);
  });

  it('keeps the dialog route in the handback when a dialog opens after a value was sent', async () => {
    const site = registrationSite();
    const click = site.host.clickTargetRef.bind(site.host);
    site.host.clickTargetRef = async (ref, onCommit) => {
      const navigated = await click(ref, onCommit);
      site.host.dialog = { pending: true, type: 'confirm' };
      return navigated;
    };
    const { result } = await site.run([...FIELD_CHECKS, TEXT_CHECK]);
    expect(result.status).toBe('needs_review');
    expect(result.output).toContain('dialog_pending: hand back to main model handle_dialog approval gate');
    expect(result.output).toContain('Already sent by this run: Attendee name = Alex Chen');
    expect(site.registers).toHaveLength(1);
  });

  it('does not certify a wrong value the caller asked to check, even when the server accepts it', async () => {
    const site = registrationSite({ generate: (step) => (step === 1 ? 'alex.chen@example.com' : FIELDS[step][1]) });
    const { result } = await site.run([...FIELD_CHECKS, TEXT_CHECK]);
    expect(result.status).not.toBe('done_verified');
    expect(site.registers.at(-1)?.done).toBe(true);
  });

  it('does not certify a skipped value the caller asked to check on a lenient form', async () => {
    const site = registrationSite({ acceptEmpty: true, skipTyping: 1 });
    const { result } = await site.run([...FIELD_CHECKS, TEXT_CHECK]);
    expect(result.status).not.toBe('done_verified');
    expect(site.registers.map((event) => event.value)).toEqual(['Alex Chen', '', 'Design Systems']);
  });

  it('ignores a hidden success heading and keeps going until the visible completion page', async () => {
    const site = registrationSite({ stepHeadings: [{ text: PHRASE, visible: false }] });
    const { result } = await site.run([FIELD_CHECKS[0], TEXT_CHECK]);
    expect(result.status).toBe('done_verified');
    expectOneRegistration(site.registers);
  });

  it('does not certify a hidden success heading after a click that changed nothing', async () => {
    const page = snapshot('Profile', [button('tref_save', 'Save')], URL);
    page.snapshot.headings.push({ level: 2, text: 'Saved' });
    const host = new FakeHost([page]);
    host.url = URL;
    host.visibleText = 'Profile\nSave';
    const model = stubSystemOne(() => answers({ target: 'tref_save' }));
    const result = await runLoop(host, model, { task: 'Click Save', assertions: [{ kind: 'element_text_includes', needle: 'Saved' }] });
    expect(result.status).not.toBe('done_verified');
    expect(host.clicks.length).toBeGreaterThanOrEqual(1);
  });

  it('does not treat success copy that was already visible before typing as completion', async () => {
    const site = registrationSite({ stepHeadings: [{ text: `Step 4: ${PHRASE}`, visible: true }] });
    const { result } = await site.run(PAGE_CHECKS);
    expect(result.status).not.toBe('done_verified');
    expectOneRegistration(site.registers);
    expect(result.output).toContain('Already sent by this run: Attendee name = Alex Chen');
  });

  it('accepts Enter as the submit action', async () => {
    const site = registrationSite({ enter: true });
    const { result } = await site.run([...FIELD_CHECKS, TEXT_CHECK]);
    expect(result.status).toBe('done_verified');
    expect(site.host.clicks).toEqual(['Enter', 'Enter', 'Enter']);
    expectOneRegistration(site.registers);
  });

  it('accepts a fetch submit that swaps the page without navigation', async () => {
    const site = registrationSite({
      commit: (_step, value) => ({
        leftDocument: false,
        sent: [{ url: 'http://127.0.0.1:18776/api/register', body: JSON.stringify({ field: { value } }) }],
      }),
    });
    const { result } = await site.run([...FIELD_CHECKS, TEXT_CHECK]);
    expect(result.status).toBe('done_verified');
    expectOneRegistration(site.registers);
  });

  it('does not count a navigation that carried other data as sending the typed value', async () => {
    const site = registrationSite({
      commit: (step, value) => (step === 0
        ? { leftDocument: true, sent: [{ url: 'http://127.0.0.1:18776/help?topic=registration', body: '' }] }
        : formPost(value)),
    });
    const { result } = await site.run(PAGE_CHECKS);
    expect(result.status).toBe('fallback');
    expect(result.reason).toBe('form_unconfirmed');
    expect(result.output).toContain('Attendee name: the page changed before the value was sent');
  });

  it('certifies a fill-only goal from the live field without any submit', async () => {
    const site = registrationSite();
    const { result } = await site.run([FIELD_CHECKS[0]], 'Fill Attendee name with Alex Chen. Do not submit the form.');
    expect(result.status).toBe('done_verified');
    expect(site.host.clicks).toEqual([]);
    expect(site.registers).toEqual([]);
    expect(result.metadata?.sentFormData).toBeUndefined();
  });

  it('finishes a fill-only goal whose other check is static page copy', async () => {
    const site = registrationSite();
    const { result } = await site.run(
      [FIELD_CHECKS[0], { kind: 'title_includes', needle: TITLE }],
      'Fill Attendee name with Alex Chen. Do not submit the form.',
    );
    expect(result.status).toBe('done_verified');
    expect(site.registers).toEqual([]);
  });

  it.each([
    { name: 'certifies an unreadable editor from a page that changed after typing', before: 'Compose', status: 'done_verified' },
    { name: 'does not certify an unreadable editor from copy that was already shown', before: 'Comment posted', status: 'stalled' },
  ])('$name', async ({ before, status }) => {
    const editor = { ...button('tref_editor', 'Comment', 10), tag: 'div', role: 'textbox', text: '', ariaLabel: 'Comment', selectorHint: '#editor' };
    const compose = snapshot('Discussion', [editor, button('tref_post', 'Post', 60)], URL);
    const posted = snapshot('Discussion', [button('tref_reply', 'Reply', 10)], URL);
    posted.snapshot.headings.push({ level: 2, text: 'Comment posted' });
    compose.snapshot.headings.push({ level: 2, text: before });
    const host = new FakeHost([compose]);
    host.url = URL;
    host.visibleText = `Discussion\n${before}`;
    host.typeTargetRef = async (ref, text) => {
      host.types.push({ id: ref.refId, text });
    };
    host.clickTargetRef = async (ref, onCommit) => {
      host.clicks.push(ref.refId);
      if (ref.refId !== 'tref_post') return;
      host.pages = [posted];
      host.visibleText = 'Discussion\nComment posted\nReply';
      onCommit?.({ leftDocument: false, sent: [{ url: `${URL}/comments`, body: JSON.stringify({ html: '<p>Thanks</p>' }) }] });
    };
    const model = stubSystemOne(() => (host.types.length === 0
      ? answers({ operation: 'type', target: 'tref_editor' })
      : host.clicks.length === 0 ? answers({ target: 'tref_post' }) : answers({ operation: 'wait', target: 'no_target' })));
    const result = await runLoop(host, model, {
      task: 'Write Thanks in the comment editor and post it',
      assertions: [{ kind: 'element_text_includes', needle: 'Comment posted' }],
    }, context(), { quickType: async () => 'Thanks' });
    expect(result.status).toBe(status);
    expect(host.clicks.filter((id) => id === 'tref_post')).toHaveLength(1);
  });

  it('falls back to task extraction and warns the dropped count when every check lacks kind', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const site = registrationSite();
    const { result } = await site.run(LEGACY_CHECKS);
    expect(warn).toHaveBeenCalledWith('[jevBrowserAssertions] dropped all 4 assertions; extracting from task');
    expect(result.status).toBe('done_verified');
    expect(result.metadata?.assertions).toEqual([expect.objectContaining({ kind: 'element_text_includes', needle: PHRASE })]);
    expectOneRegistration(site.registers);
  });
});
