import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { quickTask, type QuickModelResult } from '../../../../../src/host/model/quickModel';
import { answers, button, context, FakeHost, snapshot, stubSystemOne } from './jevBrowserTestKit';

vi.mock('../../../../../src/host/model/quickModel', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/model/quickModel')>(),
  quickTask: vi.fn(),
}));

async function runType(generated: QuickModelResult) {
  const host = new FakeHost([snapshot('Form', [{ ...button('tref_note', 'Note'), tag: 'input' }])]);
  const systemOne = stubSystemOne(() => host.types.length === 0
    ? answers({ operation: 'type', target: 'tref_note' })
    : answers({ operation: 'stop', done: 0.95 }));
  const warn = vi.fn();
  const abortSignal = new AbortController().signal;
  const ctx = { ...context(), logger: { warn }, abortSignal };
  const driver = resolveBrowserJevStep({ systemOne, host });
  if (!driver) throw new Error('driver unarmed');

  vi.mocked(quickTask).mockResolvedValueOnce(generated);
  const result = await driver.run({ task: 'Fill the note field' }, ctx);
  expect(quickTask).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('Field: Note'), 64, abortSignal, { literalText: true },
  );
  return { result, warn, types: host.types };
}

describe('browser Jev step production quick type', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
    vi.mocked(quickTask).mockReset();
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    {
      name: 'failed call',
      generated: { success: false, failureReason: 'empty_response' } satisfies QuickModelResult,
      reason: 'type_value_request_failed',
      warning: ['browser jev step quick type failed', { failureReason: 'empty_response' }],
    },
    {
      name: 'truncated response',
      generated: { success: false, failureReason: 'truncated_response' } satisfies QuickModelResult,
      reason: 'type_value_truncated',
      warning: ['browser jev step quick type returned truncated content', { failureReason: 'truncated_response' }],
    },
    {
      name: 'blank content',
      generated: { success: true, content: ' \n ' } satisfies QuickModelResult,
      reason: 'type_value_empty',
      warning: ['browser jev step quick type returned blank content'],
    },
  ])('logs the cause and hands back on $name', async ({ generated, reason, warning }) => {
    const { result, warn, types } = await runType(generated);
    expect(result.output).toBe(`Jev browser step fallback: ${reason}`);
    expect(result.metadata).toMatchObject({ status: 'fallback', reason, steps: 0 });
    expect(warn).toHaveBeenCalledExactlyOnceWith(...warning);
    expect(types).toEqual([]);
  });

  it('types the generated value without warning', async () => {
    const { warn, types } = await runType({ success: true, content: ' New note\n ' });
    expect(types).toEqual([{ id: 'tref_note', text: 'New note' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('strips trailing completion clauses containing non-form_value_equals needles from quickType prompt', async () => {
    const host = new FakeHost([snapshot('Register', [{ ...button('tref_name', 'Attendee name'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => host.types.length === 0
      ? answers({ operation: 'type', target: 'tref_name' })
      : answers({ operation: 'stop', target: 'no_target', done: 0.95 }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: 'Alex Chen' });
    await driver.run(
      {
        task: 'Fill Attendee name=Alex Chen and click Next. Keep going until the page shows "Registration complete".',
        assertions: [{ id: 'a1', kind: 'element_text_includes', needle: 'Registration complete' }],
      },
      { ...context(), logger: { warn } },
    );

    const promptSent = vi.mocked(quickTask).mock.calls[0]?.[0] ?? '';
    expect(promptSent).toContain('Attendee name=Alex Chen');
    expect(promptSent).not.toContain('Registration complete');
    expect(host.types).toEqual([{ id: 'tref_name', text: 'Alex Chen' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('hands back type_value_assertion_needle with zero typeTargetRef when quickType echoes completion needle', async () => {
    const host = new FakeHost([snapshot('Register', [{ ...button('tref_name', 'Attendee name'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => answers({ operation: 'type', target: 'tref_name' }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: '  registration complete  ' });
    const result = await driver.run(
      {
        task: 'Fill Attendee name=Alex Chen. Keep going until the page shows "Registration complete".',
        assertions: [{ id: 'a1', kind: 'element_text_includes', needle: 'Registration complete' }],
      },
      { ...context(), logger: { warn } },
    );

    expect(host.types).toEqual([]);
    expect(result.output).toBe('Jev browser step fallback: type_value_assertion_needle');
    expect(result.metadata).toMatchObject({ status: 'fallback', reason: 'type_value_assertion_needle', steps: 0 });
    expect(warn).toHaveBeenCalledWith(
      'browser jev step quick type matched assertion needle',
      { field: 'Attendee name', reason: 'type_value_assertion_needle' },
    );
  });

  it('allows typing a value matching a form_value_equals assertion needle', async () => {
    const host = new FakeHost([snapshot('Register', [{ ...button('tref_name', 'Attendee name'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => host.types.length === 0
      ? answers({ operation: 'type', target: 'tref_name' })
      : answers({ operation: 'stop', target: 'no_target', done: 0.95 }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: 'Alex Chen' });
    await driver.run(
      {
        task: 'Fill Attendee name until Alex Chen is entered.',
        assertions: [{ id: 'a1', kind: 'form_value_equals', needle: 'Alex Chen' }],
      },
      { ...context(), logger: { warn } },
    );

    const promptSent = vi.mocked(quickTask).mock.calls[0]?.[0] ?? '';
    expect(promptSent).toContain('Alex Chen');
    expect(host.types).toEqual([{ id: 'tref_name', text: 'Alex Chen' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not reject self-extracted quoted values to type when assertions are omitted, but still rejects completion-clause needles', async () => {
    const host1 = new FakeHost([snapshot('Form', [{ ...button('tref_note', '备注'), tag: 'input' }])]);
    const systemOne1 = stubSystemOne(() => host1.types.length === 0
      ? answers({ operation: 'type', target: 'tref_note' })
      : answers({ operation: 'stop', target: 'no_target', done: 0.95 }));
    const warn1 = vi.fn();
    const driver1 = resolveBrowserJevStep({ systemOne: systemOne1, host: host1 });
    if (!driver1) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: '明天开会' });
    await driver1.run(
      { task: '把备注填成「明天开会」，直到页面显示「已保存」' },
      { ...context(), logger: { warn: warn1 } },
    );
    expect(host1.types).toEqual([{ id: 'tref_note', text: '明天开会' }]);
    expect(warn1).not.toHaveBeenCalled();

    const host2 = new FakeHost([snapshot('Form', [{ ...button('tref_note', '备注'), tag: 'input' }])]);
    const systemOne2 = stubSystemOne(() => answers({ operation: 'type', target: 'tref_note' }));
    const warn2 = vi.fn();
    const driver2 = resolveBrowserJevStep({ systemOne: systemOne2, host: host2 });
    if (!driver2) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: '已保存' });
    const res2 = await driver2.run(
      { task: '把备注填成「明天开会」，直到页面显示「已保存」' },
      { ...context(), logger: { warn: warn2 } },
    );
    expect(host2.types).toEqual([]);
    expect(res2.metadata).toMatchObject({ status: 'fallback', reason: 'type_value_assertion_needle' });
  });

  it('keeps a fill literal that comes after 直到 in the quickType prompt and types it', async () => {
    const host = new FakeHost([snapshot('Form', [{ ...button('tref_name', '姓名'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => host.types.length === 0
      ? answers({ operation: 'type', target: 'tref_name' })
      : answers({ operation: 'stop', target: 'no_target', done: 0.95 }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');

    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: '张三' });
    const result = await driver.run(
      { task: '请登记。直到出现姓名框，然后把名字填成「张三」' },
      { ...context(), logger: { warn } },
    );

    const promptSent = vi.mocked(quickTask).mock.calls[0]?.[0] ?? '';
    expect(promptSent).toContain('把名字填成「张三」');
    expect(promptSent).toContain('张三');
    expect(host.types).toEqual([{ id: 'tref_name', text: '张三' }]);
    expect(result.metadata?.reason).not.toBe('type_value_assertion_needle');
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not falsely done_verified when a fill task quotes the field label resolved via <label for>', async () => {
    const emailField = {
      ...button('tref_email', 'Email', 10),
      tag: 'input',
      role: null,
      text: '',
      ariaLabel: null,
      selectorHint: '#email',
    };
    const host = new FakeHost([snapshot('Form', [emailField])]);
    const systemOne = stubSystemOne(() => answers({ operation: 'stop', target: 'no_target', done: 0.95 }));
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');

    const result = await driver.run(
      { task: 'Fill in the "Email" field' },
      { ...context(), logger: { warn: vi.fn() } },
    );
    expect(result.metadata?.status).not.toBe('done_verified');
  });

  it('projects has_value=true and (populated) after typing without leaking raw typed values and logs structured decisions', async () => {
    const nameField = {
      ...button('tref_name', 'Attendee name', 10),
      tag: 'input',
      role: null,
      text: '',
      ariaLabel: null,
      selectorHint: '#attendee_name',
    };
    const nextBtn = button('tref_next', 'Next', 60);
    const page1 = snapshot('Step 1', [nameField, nextBtn], 'http://127.0.0.1/register/1');
    page1.extras = [
      { inputType: 'text', autocomplete: null, accept: null, hasValue: false, inputName: 'attendee_name', elementId: 'attendee_name' },
      { inputType: null, autocomplete: null, accept: null, hasValue: false },
    ];
    const donePage = snapshot('Registration complete', [button('tref_done', 'Registration complete', 10)], 'http://127.0.0.1/register/done');

    const host = new FakeHost([page1]);
    host.typeTargetRef = async (ref, text) => {
      host.types.push({ id: ref.refId, text });
      host.formValues = { attendee_name: text };
    };
    host.clickTargetRef = async (ref, onCommit) => {
      host.clicks.push(ref.refId);
      if (ref.refId === 'tref_next') {
        // The form POST carries the typed value; the next document has no inputs.
        onCommit?.({ leftDocument: true, sent: [{ url: host.url, body: `attendee_name=${encodeURIComponent(host.formValues.attendee_name ?? '')}` }] });
        host.pages = [donePage];
        host.url = 'http://127.0.0.1/register/done';
        host.formValues = {};
        return 'navigated';
      }
    };

    const capturedCalls: Array<{ state: Record<string, unknown>; questions: Record<string, unknown> }> = [];
    const systemOne = vi.fn(async (state: Record<string, unknown>, questions: Record<string, unknown>) => {
      capturedCalls.push({ state, questions });
      if (capturedCalls.length === 1) {
        return answers({ operation: 'type', opConf: 0.92, target: 'tref_name', targetConf: 0.91 });
      }
      return answers({ operation: 'click', opConf: 0.94, target: 'tref_next', targetConf: 0.95 });
    });

    const info = vi.fn();
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');
    vi.mocked(quickTask).mockResolvedValueOnce({ success: true, content: 'Alex Chen' });

    const result = await driver.run(
      {
        task: 'Fill Attendee name=Alex Chen and click Next. Keep going until the page shows "Registration complete".',
        assertions: [{ id: 'a1', kind: 'element_text_includes', needle: 'Registration complete' }],
      },
      { ...context(), logger: { info, warn } },
    );

    expect(result.metadata).toMatchObject({ status: 'done_verified', steps: 2, jevCalls: 2 });
    expect(capturedCalls).toHaveLength(2);

    const call1Targets = capturedCalls[0].state.targets as Record<string, { has_value: boolean }>;
    const call2Targets = capturedCalls[1].state.targets as Record<string, { has_value: boolean }>;
    const call2Criteria = (capturedCalls[1].questions.target as { criteria: Record<string, string> }).criteria;

    expect(call1Targets.tref_name.has_value).toBe(false);
    expect(call2Targets.tref_name.has_value).toBe(true);
    expect(call2Criteria.tref_name).toBe('INPUT (populated) Attendee name (in view)');
    // Privacy: raw typed value never reaches Jev state, labels, or decision logs
    expect(JSON.stringify(capturedCalls[1].state.targets)).not.toContain('Alex Chen');
    expect(JSON.stringify(call2Criteria)).not.toContain('Alex Chen');
    expect(info).toHaveBeenCalledWith(
      'browser jev step decision',
      expect.objectContaining({
        step: 1,
        jevCall: 1,
        operationChoice: 'type',
        operationConfidence: 0.92,
        targetChoice: 'tref_name',
        targetName: 'Attendee name',
        targetConfidence: 0.91,
        ok: true,
        reason: null,
      }),
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain('Alex Chen');
  });
});
