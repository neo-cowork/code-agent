import { GAME_VALIDATION_TIMEOUTS } from '../../../shared/constants/game';
import { runBrowserJob } from '../../runtime/browserHost/client';
import { smokeHostFailure } from '../../runtime/browserHost/smokeHostFailure';

export const DEFAULT_RUNTIME_SMOKE_TIMEOUT_MS = GAME_VALIDATION_TIMEOUTS.RUNTIME_SMOKE_MS;

export interface RuntimeSmokeSummary {
  attempted: boolean;
  skipped?: boolean;
  passed: boolean;
  failures: string[];
  checks: string[];
}

export async function runRuntimeSmoke(filePath: string, timeoutMs: number): Promise<RuntimeSmokeSummary> {
  try {
    return await runBrowserJob('runtimeSmoke', { filePath, timeoutMs });
  } catch (error) {
    return smokeHostFailure('runtime', error);
  }
}
