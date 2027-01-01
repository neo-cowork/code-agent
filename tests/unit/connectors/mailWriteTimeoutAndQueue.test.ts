// Evidence class: hermetic-protocol (execFile + passive TCC probe stubbed through mailConnector.execute).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface DeferredExecCall {
  args: string[];
  timeout: number | undefined;
  resolve: (stdout: string) => void;
  reject: (error: Error) => void;
}

const mocks = vi.hoisted(() => ({
  timeouts: [] as Array<number | undefined>,
  probeCode: 0 as number,
  probedTargets: [] as string[],
  manualQueue: false,
  pendingCalls: [] as DeferredExecCall[],
  immediateOutcome: { stdout: 'Weekly report\n' } as { stdout?: string; error?: Error },
  warnLogs: [] as Array<{ context: string; message: string; meta: unknown }>,
}));

vi.mock('child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    options: { timeout?: number },
    callback: (error: unknown, result?: { stdout: string; stderr: string }) => void,
  ) => {
    mocks.timeouts.push(options.timeout);
    if (mocks.manualQueue) {
      mocks.pendingCalls.push({
        args,
        timeout: options.timeout,
        resolve: (stdout: string) => callback(null, { stdout, stderr: '' }),
        reject: (error: Error) => callback(error),
      });
      return;
    }
    if (mocks.immediateOutcome.error) {
      callback(mocks.immediateOutcome.error);
      return;
    }
    callback(null, { stdout: mocks.immediateOutcome.stdout ?? '', stderr: '' });
  },
}));

vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => ({}),
}));

vi.mock('../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => ({
    AEDeterminePermissionToAutomateTarget: async (target: string, ask: boolean) => {
      expect(ask).toBe(false);
      mocks.probedTargets.push(target);
      return mocks.probeCode;
    },
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: (context: string) => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: (message: string, meta?: unknown) => {
      mocks.warnLogs.push({ context, message, meta });
    },
    error: vi.fn(),
  }),
}));

import { mailConnector } from '../../../src/host/connectors/native/mail';
import {
  APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS,
  MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS,
} from '../../../src/shared/constants/envAssist';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  Object.assign(mocks, {
    timeouts: [],
    probeCode: 0,
    probedTargets: [],
    manualQueue: false,
    pendingCalls: [],
    immediateOutcome: { stdout: 'Weekly report\n' },
    warnLogs: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
  for (const pending of mocks.pendingCalls.splice(0)) {
    pending.resolve('');
  }
  Object.defineProperty(process, 'platform', platform);
});

it('reads one complete ID snapshot without a sync, body or subject query', async () => {
  mocks.manualQueue = true;
  const snapshot = mailConnector.readWakeSnapshot!('Fixture Mail');
  await vi.waitFor(() => expect(mocks.pendingCalls).toHaveLength(1));
  const call = mocks.pendingCalls.shift()!;
  const script = call.args.join(' ');
  expect(script).toContain('count of messages of targetMailbox');
  expect(script).toContain('id of every message of targetMailbox');
  expect(script).not.toMatch(/synchronize|subject of|content of/);
  const ids = Array.from({ length: 1601 }, (_, i) => 301 + i);
  call.resolve([ids.length, ...ids].join('\n'));
  await expect(snapshot).resolves.toEqual({ total: ids.length, ids });
});

it('distinguishes an empty inbox from missing count output', async () => {
  mocks.immediateOutcome.stdout = '0\n';
  await expect(mailConnector.readWakeSnapshot!('Fixture Mail')).resolves.toEqual({ total: 0, ids: [] });
  mocks.immediateOutcome.stdout = '';
  await expect(mailConnector.readWakeSnapshot!('Fixture Mail')).rejects.toThrow('mail_count_missing');
});

describe('mailConnector write timeout budgets and AppleScript serialization', () => {
  describe.each([
    ['draft_message', { to: ['recipient@example.test'], subject: 'Weekly report', content: 'Draft body' }],
    ['send_message', { to: ['recipient@example.test'], subject: 'Weekly report', content: 'Send body' }],
  ] as const)('%s timeout selection', (action, payload) => {
    beforeEach(() => {
      if (action === 'send_message') mocks.immediateOutcome.stdout = 'true';
    });
    it('expires behind a stuck head and never launches after release', async () => {
      vi.useFakeTimers();
      mocks.manualQueue = true;
      const head = mailConnector.execute('list_messages', { mailbox: 'INBOX' });
      const rejected = vi.fn();
      const write = mailConnector.execute(action, payload).catch(rejected);
      const tail = mailConnector.execute('list_messages', { mailbox: 'Archive' });
      await vi.advanceTimersByTimeAsync(65_000);
      expect(rejected).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ code: 'MAIL_WRITE_QUEUE_TIMEOUT' }));
      expect(mocks.warnLogs[0].meta).toEqual({ code: 'MAIL_WRITE_QUEUE_TIMEOUT', waitMs: 65_001 });
      expect(mocks.pendingCalls).toHaveLength(1);
      mocks.pendingCalls[0].resolve('');
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.pendingCalls).toHaveLength(2);
      expect(mocks.pendingCalls[1].args.join(' ')).not.toContain('make new outgoing message');
      expect(mocks.pendingCalls[1].args.join(' ')).toContain('Archive');
      mocks.pendingCalls[1].resolve('');
      await Promise.all([head, write, tail]);
      expect(mocks.timeouts).toHaveLength(2);
      expect(mocks.probedTargets).toEqual(['com.apple.mail', 'com.apple.mail']);
    });

    it.each([[0, 45_000], [-1744, 80_000]])('caps the launch after 30 seconds for probe %i', async (probe, timeout) => {
      vi.useFakeTimers();
      mocks.manualQueue = true;
      mocks.probeCode = probe;
      const head = mailConnector.execute('list_messages', { mailbox: 'INBOX' });
      const write = mailConnector.execute(action, payload);
      await vi.advanceTimersByTimeAsync(30_000);
      mocks.pendingCalls[0].resolve('');
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.pendingCalls[1].timeout).toBe(timeout);
      mocks.pendingCalls[1].resolve(action === 'send_message' ? 'true' : 'Weekly report');
      await Promise.all([head, write]);
    });

    it.each([
      [-1744, 'undecided'],
      [-600, 'not_running'],
    ])('uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is %s (%s)', async (probeCode) => {
      mocks.probeCode = probeCode;
      await mailConnector.execute(action, payload);
      expect(mocks.timeouts).toEqual([APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS]);
      expect(mocks.probedTargets).toEqual(['com.apple.mail']);
    });

    it('uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0)', async () => {
      mocks.probeCode = 0;
      await mailConnector.execute(action, payload);
      expect(MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS).toBeGreaterThan(15_000);
      expect(mocks.timeouts).toEqual([MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS]);
      expect(mocks.probedTargets).toEqual(['com.apple.mail']);
    });
  });

  it('serializes concurrent list_messages and draft_message calls without overlapping osascript executions', async () => {
    mocks.manualQueue = true;
    mocks.probeCode = 0;

    const listPromise = mailConnector.execute('list_messages', { mailbox: 'INBOX' });
    const draftPromise = mailConnector.execute('draft_message', {
      to: ['recipient@example.test'],
      subject: 'Serialized draft',
      content: 'Body text',
    });

    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.pendingCalls).toHaveLength(1);
    expect(mocks.probedTargets).toEqual(['com.apple.mail']);

    mocks.pendingCalls[0].resolve('101|Hello|sender@example.test|2026-12-05T10:00:00|true\n');
    const listResult = await listPromise;
    expect(listResult.data).toHaveLength(1);

    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.pendingCalls).toHaveLength(2);
    expect(mocks.pendingCalls[1].timeout).toBe(MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS);

    mocks.pendingCalls[1].resolve('Serialized draft\n');
    const draftResult = await draftPromise;
    expect(draftResult.data).toMatchObject({ subject: 'Serialized draft', saved: true });
  });

  it('continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata', async () => {
    mocks.manualQueue = true;
    mocks.probeCode = 0;

    const failingList = mailConnector.execute('list_messages', { mailbox: 'INBOX' });
    const queuedDraft = mailConnector.execute('draft_message', {
      to: ['recipient@example.test'],
      subject: 'Draft after failure',
      content: 'Confidential body',
    });
    const listErrorPromise = failingList.then(
      () => undefined,
      (error: unknown) => error,
    );

    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.pendingCalls).toHaveLength(1);

    const timeoutError = Object.assign(new Error('Command failed: osascript -e tell application "Mail"'), {
      killed: true,
      signal: 'SIGTERM',
    });
    mocks.pendingCalls[0].reject(timeoutError);
    expect(await listErrorPromise).toBe(timeoutError);

    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.pendingCalls).toHaveLength(2);

    mocks.pendingCalls[1].resolve('Draft after failure\n');
    const draftResult = await queuedDraft;
    expect(draftResult.data).toMatchObject({ subject: 'Draft after failure', saved: true });

    expect(mocks.warnLogs).toHaveLength(1);
    expect(mocks.warnLogs[0]).toMatchObject({
      context: 'AppleScriptDate',
      meta: {
        permissionTarget: 'com.apple.mail',
        timeoutMs: 15_000,
        elapsedMs: expect.any(Number),
        killed: true,
        signal: 'SIGTERM',
      },
    });
    const serializedLog = JSON.stringify(mocks.warnLogs);
    expect(serializedLog).not.toContain('recipient@example.test');
    expect(serializedLog).not.toContain('Draft after failure');
    expect(serializedLog).not.toContain('tell application');
  });
});
