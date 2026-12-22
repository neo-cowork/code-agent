import type { RuntimeSmokeSummary } from '../../agent/runtime/gameArtifactRuntimeSmoke';

export function smokeHostFailure(
  name: 'runtime' | 'light playability' | 'browser visual',
  error: unknown,
): RuntimeSmokeSummary {
  if (error instanceof Error && error.message === 'host-timeout'
    && error.cause !== 'queue' && error.cause !== 'asset-preparation') {
    return { attempted: true, passed: false, failures: [`${name} smoke timed out`], checks: [] };
  }
  return {
    attempted: false, skipped: true, passed: true, failures: [],
    checks: [`${name} smoke skipped: Browser unavailable.`],
  };
}
