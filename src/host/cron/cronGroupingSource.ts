import { getArtifactRefreshMetadata, GROUPING_SOURCE_SESSION_ID } from '../../shared/artifactStandingRefresh';
import type { CreateCronJobDefinition } from '../../shared/contract/cron';
import { getAuthService } from '../services/auth/authService';
import { getDatabase } from '../services/core/databaseService';

export function artifactGroupingSourceId(metadata: Record<string, unknown> | undefined): string | undefined {
  const id = metadata?.[GROUPING_SOURCE_SESSION_ID];
  return typeof id === 'string' && id.trim() && getArtifactRefreshMetadata(metadata) ? id : undefined;
}

/** Trust only an explicit, owned session ID. Never look up a source by file path. */
export function validateCronGroupingSource(input: CreateCronJobDefinition): CreateCronJobDefinition {
  if (!input.metadata || !Object.hasOwn(input.metadata, GROUPING_SOURCE_SESSION_ID)) return input;
  const id = input.runsOn === 'local' && input.action?.type === 'agent' ? artifactGroupingSourceId(input.metadata) : undefined;
  if (id) {
    const row = getDatabase().getOwnedSessionRow(id, getAuthService().getCurrentUser()?.id ?? null);
    if (row && !row.isDeleted) return input;
  }
  const { [GROUPING_SOURCE_SESSION_ID]: _ignored, ...metadata } = input.metadata;
  return { ...input, metadata };
}
