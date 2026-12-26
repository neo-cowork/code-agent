import { clearSessionCachePrompt } from '../agent/runtime/turnCostPersistence';
import { clearSessionCacheHits } from '../model/cacheHitObservation';
import { clearSessionSecretTaint } from '../security/secretTaintRegistry';
import { getToolSearchService } from '../services/toolSearch/toolSearchService';
import { releaseMemoryIndexSnapshot } from '../lightMemory/indexLoader';

/** Release process-local observations when a host session ends. */
export function clearSessionRuntimeCaches(sessionId: string): void {
  clearSessionCachePrompt(sessionId);
  clearSessionCacheHits(sessionId);
  clearSessionSecretTaint(sessionId);
  getToolSearchService().releaseSession(sessionId);
  releaseMemoryIndexSnapshot(sessionId);
}
