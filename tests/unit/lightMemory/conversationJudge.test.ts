import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { SESSION_JUDGE } from '../../../src/shared/constants';
import { judgeConversation } from '../../../src/host/lightMemory/conversationJudge';
import { memoryTask } from '../../../src/host/model/quickModel';

vi.mock('../../../src/host/model/quickModel', () => ({ memoryTask: vi.fn() }));

const model = vi.mocked(memoryTask);
const input = { userMessages: ['Help me summarize the sales report.'] };
const truncated = { success: true, content: '{"worth": true, "title": "Sales report' };
const accepted = { success: true, content: '{"worth": true, "title": "Sales report"}' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('conversation judge model attempts', () => {
  const warn = expect.stringMatching(/WARN \[ConversationJudge\]/);
  let stderr: MockInstance<typeof console.error>;

  beforeEach(() => {
    model.mockReset();
    stderr = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    vi.useRealTimers();
    stderr.mockRestore();
  });

  it('retries a mid-string truncation with the larger token budget', async () => {
    model.mockResolvedValueOnce(truncated).mockResolvedValueOnce(accepted);
    expect(await judgeConversation(input)).toMatchObject({ source: 'llm', title: 'Sales report' });
    expect(model).toHaveBeenCalledTimes(2);
    const prompt = model.mock.calls[0][0];
    expect(model).toHaveBeenNthCalledWith(1, prompt, SESSION_JUDGE.MAX_TOKENS);
    expect(model).toHaveBeenNthCalledWith(2, prompt, SESSION_JUDGE.RETRY_MAX_TOKENS);
    expect(stderr).toHaveBeenCalledWith(warn, { reason: 'truncated_json', attempt: 1 });
  });

  it('falls back after two truncations and logs the final reason', async () => {
    model.mockResolvedValue(truncated);
    expect(await judgeConversation(input)).toMatchObject({ source: 'heuristic' });
    expect(model).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining('Conversation judgment unparsable, using heuristic'),
      { reason: 'truncated_json', attempt: 2 },
    );
  });

  it.each([
    ['{ "worth": true, }', 'invalid_json'],
    ['I cannot judge this conversation.', 'no_json'],
    ['{"worth": true, "title": ""}', 'missing_title'],
  ])('does not retry %s (%s)', async (content, reason) => {
    model.mockResolvedValue({ success: true, content });
    expect(await judgeConversation(input)).toMatchObject({ source: 'heuristic' });
    expect(model).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledWith(warn, { reason, attempt: 1 });
  });

  it('retries a model-reported empty response', async () => {
    model
      .mockResolvedValueOnce({ success: false, error: 'Empty response', failureReason: 'empty_response' })
      .mockResolvedValueOnce(accepted);
    expect(await judgeConversation(input)).toMatchObject({ source: 'llm' });
    expect(model).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledWith(warn, { reason: 'empty_response', attempt: 1 });
  });

  it('falls back without retry when the model is unavailable', async () => {
    const error = 'Model not configured';
    model.mockResolvedValue({ success: false, error, failureReason: 'not_configured' });
    expect(await judgeConversation(input)).toMatchObject({ source: 'heuristic' });
    expect(model).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledWith(warn, { reason: 'model_unavailable', attempt: 1, error });
  });

  it('times out the retry at the original deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const firstAttemptMs = SESSION_JUDGE.TIMEOUT_MS / 2;
    const firstStarted = deferred<void>();
    model.mockImplementationOnce(() => {
      firstStarted.resolve();
      return new Promise((resolve) => setTimeout(() => resolve(truncated), firstAttemptMs));
    }).mockImplementationOnce(() => new Promise(() => {}));

    const judgment = judgeConversation(input);
    await firstStarted.promise;
    await vi.advanceTimersByTimeAsync(firstAttemptMs);
    expect(model).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SESSION_JUDGE.TIMEOUT_MS - firstAttemptMs);
    expect(vi.getTimerCount()).toBe(0);
    expect(await judgment).toMatchObject({ source: 'heuristic' });
    expect(stderr).toHaveBeenCalledWith(warn, expect.objectContaining({ reason: 'timeout', attempt: 2 }));
  });

  it('does not retry a truncated response that arrives after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const firstStarted = deferred<void>();
    const lateResult = deferred<typeof truncated>();
    model.mockImplementationOnce(() => {
      firstStarted.resolve();
      return lateResult.promise;
    });

    const judgment = judgeConversation(input);
    await firstStarted.promise;
    await vi.advanceTimersByTimeAsync(SESSION_JUDGE.TIMEOUT_MS);
    expect(await judgment).toMatchObject({ source: 'heuristic' });
    lateResult.resolve(truncated);
    await vi.advanceTimersByTimeAsync(0);
    expect(model).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledWith(warn, expect.objectContaining({ reason: 'timeout', attempt: 1 }));
  });

  it('honors an explicit decline with an empty title from the real log sample', async () => {
    model.mockResolvedValue({
      success: true,
      content: '{"worth": false, "isMeeting": false, "title": "", "worthKnowledge": [], "durableFacts": []}',
    });
    expect(await judgeConversation(input)).toEqual({
      worth: false,
      isMeeting: false,
      title: '',
      worthKnowledge: [],
      durableFacts: [],
      source: 'llm',
    });
    expect(model).toHaveBeenCalledTimes(1);
    expect(stderr).not.toHaveBeenCalledWith(warn, expect.anything());
  });
});
