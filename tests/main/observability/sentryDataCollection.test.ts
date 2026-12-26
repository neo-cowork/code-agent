import os from 'os';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Vitest evaluates the @sentry/* mock factory in a separate module graph from this
// file, so a vi.hoisted spy is not the function production code calls. Record the
// init arguments on globalThis from inside the factory that actually replaces the import.
const sentryNodeCalls = vi.hoisted(() => {
  const bucket: unknown[][] = [];
  (globalThis as { __sentryNodeInitCalls?: unknown[][] }).__sentryNodeInitCalls = bucket;
  return bucket;
});
const sentryReactCalls = vi.hoisted(() => {
  const bucket: unknown[][] = [];
  (globalThis as { __sentryReactInitCalls?: unknown[][] }).__sentryReactInitCalls = bucket;
  return bucket;
});

vi.mock('@sentry/node', () => {
  const calls = (globalThis as { __sentryNodeInitCalls?: unknown[][] }).__sentryNodeInitCalls ?? [];
  (globalThis as { __sentryNodeInitCalls?: unknown[][] }).__sentryNodeInitCalls = calls;
  return {
    init: (...args: unknown[]) => { calls.push(args); },
    captureException: vi.fn(),
    captureMessage: vi.fn(),
  };
});

vi.mock('@sentry/react', () => {
  const calls = (globalThis as { __sentryReactInitCalls?: unknown[][] }).__sentryReactInitCalls ?? [];
  (globalThis as { __sentryReactInitCalls?: unknown[][] }).__sentryReactInitCalls = calls;
  return {
    init: (...args: unknown[]) => { calls.push(args); },
    captureException: vi.fn(),
    setTag: vi.fn(),
  };
});

import { initSentryNode } from '../../../src/host/observability/sentryNode';
import { initSentryRenderer } from '../../../src/renderer/observability/sentryRenderer';

const V10_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
    response: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
  },
  httpBodies: [],
  urlQueryParams: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
};

function nodeInitCalls(): unknown[][] {
  return (globalThis as { __sentryNodeInitCalls?: unknown[][] }).__sentryNodeInitCalls ?? sentryNodeCalls;
}

function reactInitCalls(): unknown[][] {
  return (globalThis as { __sentryReactInitCalls?: unknown[][] }).__sentryReactInitCalls ?? sentryReactCalls;
}

describe('initSentryNode v10 dataCollection baseline', () => {
  beforeAll(() => {
    process.env.SENTRY_DSN = 'http://public@127.0.0.1:9/1';
    process.env.SENTRY_RELEASE = 'telemetry-baseline-test';
    initSentryNode();
  });

  it('passes the v10 dataCollection baseline and scrubs the home directory', () => {
    const calls = nodeInitCalls();
    expect(calls).toHaveLength(1);
    const options = calls[0][0] as {
      dataCollection: unknown;
      beforeSend: (event: Record<string, unknown>) => unknown;
    };
    expect(options.dataCollection).toEqual(V10_DATA_COLLECTION);

    const home = os.homedir();
    const event = {
      server_name: 'private-laptop.local',
      message: `failed at ${home}/secret-notes.txt`,
      exception: {
        values: [{
          value: `boom reading ${home}/secret-notes.txt`,
          stacktrace: {
            frames: [{ filename: `${home}/capture-sample.ts`, abs_path: `${home}/app.js` }],
          },
        }],
      },
      request: { data: 'secret-body', cookies: { sid: 'abc' } },
    };

    const sent = options.beforeSend(event) as typeof event;
    expect(sent).toBe(event);
    expect(sent).not.toHaveProperty('server_name');
    expect(JSON.stringify(sent)).not.toContain(home);
    expect(sent).toMatchObject({ user: { ip_address: "0.0.0.0" } });
    expect(sent.message).toBe('failed at ~/secret-notes.txt');
    expect(sent.exception.values[0].value).toBe('boom reading ~/secret-notes.txt');
    expect(sent.exception.values[0].stacktrace.frames[0].filename).toBe('~/capture-sample.ts');
    expect(sent.exception.values[0].stacktrace.frames[0].abs_path).toBe('~/app.js');
    expect(sent.request.data).toBeUndefined();
    expect(sent.request.cookies).toBeUndefined();
  });
});

describe('initSentryRenderer v10 dataCollection baseline', () => {
  beforeAll(() => {
    vi.stubEnv('VITE_SENTRY_DSN', 'http://public@127.0.0.1:9/1');
    vi.stubEnv('VITE_APP_VERSION', 'telemetry-baseline-test');
    initSentryRenderer();
  });

  it('passes the same v10 dataCollection baseline and still scrubs the event', () => {
    const calls = reactInitCalls();
    expect(calls).toHaveLength(1);
    const options = calls[0][0] as {
      dataCollection: unknown;
      beforeSend: (event: Record<string, unknown>) => unknown;
    };
    expect(options.dataCollection).toEqual(V10_DATA_COLLECTION);

    const event = {
      message: 'renderer boom',
      request: { data: 'secret-body', cookies: { sid: 'abc' } },
    };
    const sent = options.beforeSend(event) as typeof event;
    expect(sent).toBe(event);
    expect(sent.message).toBe('renderer boom');
    expect(sent.request.data).toBeUndefined();
    expect(sent.request.cookies).toBeUndefined();
  });
});
