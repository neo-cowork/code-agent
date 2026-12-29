import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ error: vi.fn(), track: vi.fn() }));
vi.mock('../../../src/host/observability/sentryNode', () => ({
  captureException: calls.error, initSentryNode: vi.fn(),
}));
vi.mock('../../../src/host/observability/posthogNode', () => ({
  trackNode: calls.track, initPostHogNode: vi.fn(),
}));
import { runDevTelemetry } from '../../../src/host/observability/devTelemetry';

const bundle = 'com.linchen.code-agent.dev6';
const run = Date.now() + '-' + 'a'.repeat(32);
beforeEach(() => {
  for (const [name, value] of Object.entries({
    CODE_AGENT_BUNDLE_ID: bundle, CODE_AGENT_TAURI_BOOT_TOKEN: 'test', NEO_DEV_TELEMETRY_RUN: run,
    SENTRY_DSN: 'test', POSTHOG_KEY: 'test', DO_NOT_TRACK: '', NEO_DISABLE_TELEMETRY: '',
  })) vi.stubEnv(name, value);
  calls.error.mockReturnValue('b'.repeat(32));
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it('binds both SDK calls to the installed Dev slot and fresh launch', () => {
  expect(runDevTelemetry({})).toMatchObject({ bundle, run, eventId: 'b'.repeat(32) });
  expect(calls.track).toHaveBeenCalledWith('neo_dev_acceptance',
    expect.objectContaining({ neo_acceptance: run, neo_bundle: bundle, environment: 'dev' }), 'neo-dev-' + run);
});
it.each([
  ['CODE_AGENT_BUNDLE_ID', 'com.linchen.code-agent'], ['CODE_AGENT_BUNDLE_ID', 'other.dev6'],
  ['CODE_AGENT_TAURI_BOOT_TOKEN', ''], ['NEO_DEV_TELEMETRY_RUN', '1600000000000-' + 'a'.repeat(32)],
  ['NEO_DISABLE_TELEMETRY', '1'], ['SENTRY_DSN', ''], ['POSTHOG_KEY', ''],
])('fails closed on %s', (name, value) => {
  vi.stubEnv(name, value);
  expect(runDevTelemetry({})).toBeUndefined();
  expect(calls.error).not.toHaveBeenCalled();
  expect(calls.track).not.toHaveBeenCalled();
});
