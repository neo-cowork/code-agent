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
});
