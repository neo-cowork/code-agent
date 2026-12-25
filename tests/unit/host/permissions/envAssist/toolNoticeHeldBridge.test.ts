// Evidence class: hermetic-protocol. Real bridge client and notice code; only the loopback request is stubbed.
// The shell answers one request at a time, so an open macOS dialog keeps every bridge call waiting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getMessages: async () => [], addMessageToSession: async () => undefined }),
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.stubGlobal('fetch', vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.defineProperty(process, 'platform', platform);
});

async function cardAction(code: string, shell = true): Promise<string | undefined> {
  if (shell) {
    vi.stubEnv('CODE_AGENT_ENV_ASSIST_BRIDGE_URL', 'http://127.0.0.1:9');
    vi.stubEnv('CODE_AGENT_ENV_ASSIST_BRIDGE_TOKEN', 'fixture');
  }
  const { publishEnvAssistToolNotice } = await import('../../../../../src/host/permissions/envAssist/toolNotice');
  const notice = publishEnvAssistToolNotice({
    toolName: 'reminders_create', sessionId: 'held', runId: 'r', onEvent: () => undefined,
    result: { success: false, error: 'Nothing was created.', metadata: { code } },
  });
  await vi.advanceTimersByTimeAsync(20_000);
  return (await notice)?.action?.kind;
}

describe('card button while the macOS dialog keeps the shell busy', () => {
  it('asks again in place: Settings has no entry for an app the user has not answered about', async () => {
    expect(await cardAction('awaiting_permission')).toBe('request_grant');
  });

  it('without a desktop shell it still opens Settings', async () => {
    expect(await cardAction('awaiting_permission', false)).toBe('open_settings_pane');
  });

  it('a refused app keeps depending on a shell that answers', async () => {
    expect(await cardAction('not_authorized')).toBe('open_settings_pane');
  });
});
