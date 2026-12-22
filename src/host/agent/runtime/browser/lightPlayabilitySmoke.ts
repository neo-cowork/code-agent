import type { RuntimeSmokeSummary } from '../gameArtifactRuntimeSmoke';
import { runBrowserJob } from '../../../runtime/browserHost/client';
import { smokeHostFailure } from '../../../runtime/browserHost/smokeHostFailure';

export async function runLightPlayabilitySmoke(filePath: string, timeoutMs: number): Promise<RuntimeSmokeSummary> {
  try {
    return await runBrowserJob('lightPlayabilitySmoke', { filePath, timeoutMs });
  } catch (error) {
    return smokeHostFailure('light playability', error);
  }
}
