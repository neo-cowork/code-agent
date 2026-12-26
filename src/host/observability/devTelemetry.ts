import { devSlotBundleId, devSlotFromBundleId } from '../../shared/devSlot';
import { resolvePrivacyFlags } from '../../shared/observability/privacyFlags';
import { captureException, initSentryNode } from './sentryNode';
import { initPostHogNode, trackNode } from './posthogNode';

// Explicit, expiring launch marker only. No IPC entry or account data.
export function runDevTelemetry(settings: unknown) {
  const env = process.env;
  const run = env.NEO_DEV_TELEMETRY_RUN;
  const bundle = env.CODE_AGENT_BUNDLE_ID;
  const slot = devSlotFromBundleId(bundle);
  const flags = resolvePrivacyFlags(settings, env);
  if (!run || !/^[0-9]{13}-[a-f0-9]{32}$/.test(run)
      || !env.CODE_AGENT_TAURI_BOOT_TOKEN || !slot || bundle !== devSlotBundleId(slot)
      || !flags.crashReporting || !flags.posthog || !env.SENTRY_DSN || !env.POSTHOG_KEY) return;
  const started = Date.now();
  const age = started - Number(run.slice(0, 13));
  if (age < 0 || age > 120_000) return;
  // The isolated data directory's .env loads after early SDK initialization.
  initSentryNode();
  initPostHogNode();
  const eventId = captureException(new Error('Neo Dev telemetry acceptance'), {
    tags: { neo_acceptance: run, neo_bundle: bundle },
  });
  if (!eventId) return;
  trackNode('neo_dev_acceptance', {
    neo_acceptance: run, neo_bundle: bundle, neo_trigger_ms: started, environment: 'dev', $process_person_profile: false,
  }, 'neo-dev-' + run);
  return { run, bundle, started, eventId };
}
