import { streamText } from 'ai';
import { beforeEach, expect, it, vi } from 'vitest';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import type { ModelConfig } from '../../../src/shared/contract';

const logError = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: logError, debug: vi.fn() }),
}));
vi.mock('../../../src/host/model/providers/providerResolution', () => ({
  resolveProviderBaseUrl: () => 'https://test.local/v1',
  resolveProviderApiKey: () => 'test-key',
}));
vi.mock('ai', async (importActual) => ({
  ...await importActual<typeof import('ai')>(), streamText: vi.fn(),
}));

const config = { provider: 'xiaomi', model: 'mimo-v2.5-pro', temperature: 0.7 } as ModelConfig;
const failure = '[AiSdkAdapter] inference failed';

function stream(...parts: unknown[]) {
  return {
    stream: (async function* () { yield* parts; })(),
  } as unknown as ReturnType<typeof streamText>;
}

function infer(onInferenceRetry = vi.fn()) {
  return inferenceViaAiSdk([{ role: 'user', content: 'hello' }], [], config, vi.fn(), undefined, { onInferenceRetry });
}

beforeEach(() => {
  vi.mocked(streamText).mockReset();
  logError.mockClear();
});

it('① preserves parameter rejection and code in the rejection and log without retrying 400', async () => {
  const error = { message: 'Unsupported parameter: reasoning_effort', code: 'UPSTREAM_CHAT_PARAMETER_REJECTED', status: 400 };
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  const message = `${error.message} (code=${error.code})`;
  await expect(infer()).rejects.toMatchObject({ ...error, message, cause: error });
  expect(streamText).toHaveBeenCalledTimes(1);
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({
    error: message, code: error.code, status: 400,
  }));
});

it.each([
  { label: '② nested 429', error: { error: { message: 'Rate limited', code: 'rate_limit' }, status: 429 }, text: 'Rate limited' },
  { label: 'nested statusCode 503', error: { message: 'Try later', error: { statusCode: 503 } }, text: 'Try later' },
])('retries $label with readable diagnostics', async ({ error, text }) => {
  const retry = vi.fn();
  vi.mocked(streamText)
    .mockReturnValueOnce(stream({ type: 'error', error }))
    .mockReturnValueOnce(stream({ type: 'text-delta', id: 't', text: 'ok' }, { type: 'finish', finishReason: 'stop' }));
  await expect(infer(retry)).resolves.toMatchObject({ content: 'ok' });
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining(text) }));
  expect(streamText).toHaveBeenCalledTimes(2);
});

it('keeps the original Error instance', async () => {
  const error = Object.assign(new Error('denied'), { status: 401 });
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  await expect(infer()).rejects.toBe(error);
});

it('④ tolerates a cycle, BigInt and throwing getters without replacing the cause', async () => {
  const error = {
    get detail(): never { throw new Error('broken getter'); },
    count: BigInt(1),
    code: 'BAD_INPUT', statusCode: 400,
    self: undefined as unknown,
  };
  error.self = error;
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  const rejection = await infer().catch((err: unknown) => err);
  expect(rejection).toBeInstanceOf(Error);
  expect((rejection as Error).cause).toBe(error);
  expect(rejection).toHaveProperty('code', 'BAD_INPUT');
  expect(rejection).toHaveProperty('statusCode', 400);
  expect(rejection).toHaveProperty('message', '{} (code=BAD_INPUT)');
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ error: '{} (code=BAD_INPUT)', status: 400 }));
});

it('④ redacts secrets in the thrown message and the logged error', async () => {
  const error = { message: `Rejected sk-${'a'.repeat(40)}`, code: 73 };
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  const message = 'Rejected sk-***REDACTED*** (code=73)';
  await expect(infer()).rejects.toMatchObject({ message });
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ error: message, code: 73 }));
});

it('logs a directly thrown object with redaction and no duplicate code', async () => {
  const error = { message: `BAD_INPUT sk-${'a'.repeat(40)}`, error: { code: 'BAD_INPUT', status: 400 } };
  vi.mocked(streamText).mockImplementationOnce(() => { throw error; });
  await expect(infer()).rejects.toBe(error);
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({
    error: 'BAD_INPUT sk-***REDACTED***', code: 'BAD_INPUT', status: 400,
  }));
});

it('recovers nested auth metadata when the outer code getter throws', async () => {
  const error = {
    message: 'Access denied',
    get code(): never { throw new Error('broken getter'); },
    error: { code: 'DENIED', statusCode: 401 },
  };
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  await expect(infer()).rejects.toMatchObject({ message: 'Access denied (code=DENIED)', code: 'DENIED', statusCode: 401 });
});

it.each(['code', 'error', 'error without message'])('④ preserves a 400 through health classification with a throwing %s getter', async (field) => {
  const hasMessage = field !== 'error without message';
  const error = {
    status: 400,
    ...(hasMessage && { message: `Rejected sk-${'b'.repeat(40)}` }),
    ...(field === 'code' ? { error: { code: 'REJECTED' } } : { code: 'REJECTED' }),
  };
  Object.defineProperty(error, field === 'code' ? 'code' : 'error', {
    enumerable: true,
    get() { throw new Error('broken provider getter'); },
  });
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  const message = `${hasMessage ? 'Rejected sk-***REDACTED***' : '{}'} (code=REJECTED)`;
  const rejection = await infer().catch((err: unknown) => err);
  expect(rejection).toBeInstanceOf(Error);
  expect((rejection as Error).message).toBe(message);
  expect((rejection as Error).cause).toBe(error);
  expect(rejection).toHaveProperty('code', 'REJECTED');
  expect(rejection).toHaveProperty('status', 400);
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ error: message, code: 'REJECTED', status: 400 }));
  expect(streamText).toHaveBeenCalledTimes(1);
});

it.each(['stream', 'direct'])('④ excludes cookies from %s object diagnostics', async (path) => {
  const error = {
    error: { message: 'Denied', code: 'DENIED' },
    status: 400,
    headers: { Cookie: 'sid=demo123456' },
  };
  if (path === 'stream') {
    vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  } else {
    vi.mocked(streamText).mockImplementationOnce(() => { throw error; });
  }
  const rejection = await infer().catch((err: unknown) => err);
  if (path === 'stream') {
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).cause).toBe(error);
    expect(rejection).toHaveProperty('status', 400);
    expect(rejection).toHaveProperty('code', 'DENIED');
    const message = (rejection as Error).message;
    expect(message).toContain('Denied');
    expect(message).toContain('DENIED');
    expect(message).not.toContain(error.headers.Cookie);
  } else {
    expect(rejection).toBe(error);
  }
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({
    error: expect.stringContaining('Denied'), code: 'DENIED', status: 400,
  }));
  const diagnostic = logError.mock.calls.find(([label]) => label === failure)?.[1];
  expect(JSON.stringify(diagnostic)).not.toContain(error.headers.Cookie);
  expect(streamText).toHaveBeenCalledTimes(1);
});

it.each(['stream', 'direct'])('⑥ keeps nested reason beyond the JSON preview in %s diagnostics', async (path) => {
  const error = { detail: 'x'.repeat(2100), error: { message: 'Denied', code: 'E_AUTH' }, status: 400 };
  if (path === 'stream') {
    vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  } else {
    vi.mocked(streamText).mockImplementationOnce(() => { throw error; });
  }
  const rejection = await infer().catch((err: unknown) => err);
  const message = 'Denied (code=E_AUTH)';
  if (path === 'stream') {
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).cause).toBe(error);
    expect.soft((rejection as Error).message).toBe(message);
    expect(rejection).toHaveProperty('status', 400);
    expect(rejection).toHaveProperty('code', 'E_AUTH');
  } else {
    expect(rejection).toBe(error);
  }
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({
    error: message, code: 'E_AUTH', status: 400,
  }));
  expect(streamText).toHaveBeenCalledTimes(1);
});

it('redacts nested reasons and keeps the outer reason when both exist', async () => {
  const nested = { message: `Denied sk-${'c'.repeat(40)}`, code: 'E_AUTH' };
  for (const [error, message] of [
    [{ message: '  ', error: nested, status: 400 }, 'Denied sk-***REDACTED*** (code=E_AUTH)'],
    [{ message: 'Outer', error: nested, status: 400 }, 'Outer (code=E_AUTH)'],
  ] as const) {
    vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
    await expect(infer()).rejects.toMatchObject({ message });
    expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ error: message }));
  }
});

it('bounds and sanitizes the JSON preview without a readable reason', async () => {
  const error = { headers: { Cookie: 'sid=demo123456' }, detail: 'x'.repeat(2100), status: 400 };
  vi.mocked(streamText).mockReturnValueOnce(stream({ type: 'error', error }));
  const message = JSON.stringify({ ...error, headers: { Cookie: '***REDACTED***' } }).slice(0, 2000) + '...';
  await expect(infer()).rejects.toMatchObject({ message });
  expect(logError).toHaveBeenCalledWith(failure, expect.objectContaining({ error: message }));
});
