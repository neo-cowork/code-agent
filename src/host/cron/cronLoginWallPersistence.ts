import { GROUPING_SOURCE_SESSION_ID } from '../../shared/artifactStandingRefresh';
import type { CronJobDefinition } from '../../shared/contract/cron';
import { siteOriginFromUrl } from '../../shared/utils/browserLoginWall';

interface ActiveCronJob {
  definition: CronJobDefinition;
}

const CONSENT_METADATA_FIELDS = ['loginPassThroughOrigin', 'writeGrantRoot'] as const;
const HOST_MANAGED_FIELDS = ['loginWallPause', 'loginWallStreakReset', GROUPING_SOURCE_SESSION_ID] as const;

/**
 * Guard consent and host-managed metadata fields on routine updateJob calls:
 * - loginPassThroughOrigin / writeGrantRoot keep existing string values if present
 *   in incoming metadata and can never be newly created or changed via updateJob.
 * - loginWallPause / loginWallStreakReset are owned by host pause/resume flows and
 *   survive ordinary editor round-trips without allowing callers to forge or clear them.
 * - The grouping source is set only at creation and survives all edits.
 */
export function sanitizeCronManagedMetadata(
  existingMetadata: Record<string, unknown> | undefined,
  incomingMetadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!incomingMetadata || typeof incomingMetadata !== 'object' || Array.isArray(incomingMetadata)) {
    return existingMetadata;
  }

  const nextMetadata = { ...incomingMetadata };
  let droppedAny = false;
  for (const field of CONSENT_METADATA_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(nextMetadata, field)) continue;
    const existingValue = existingMetadata?.[field];
    if (typeof existingValue === 'string') {
      nextMetadata[field] = existingValue;
    } else {
      delete nextMetadata[field];
      droppedAny = true;
    }
  }
  for (const field of HOST_MANAGED_FIELDS) {
    if (existingMetadata && Object.prototype.hasOwnProperty.call(existingMetadata, field)) {
      nextMetadata[field] = existingMetadata[field];
    } else if (Object.prototype.hasOwnProperty.call(nextMetadata, field)) {
      delete nextMetadata[field];
      droppedAny = true;
    }
  }
  if (!droppedAny) return nextMetadata;
  return Object.keys(nextMetadata).length > 0 ? nextMetadata : undefined;
}

/**
 * Persist a login pass-through origin after an explicit user consent action.
 * Runtime login-wall detection must never call this helper: the caller is the
 * renderer's "在 Neo 浏览器中登录" action and therefore has a concrete job id.
 */
export async function rememberCronLoginPassThroughOrigin(
  active: ActiveCronJob | undefined,
  siteOrigin: string,
  persistJob: (definition: CronJobDefinition) => Promise<void>,
  updatedAt?: number,
): Promise<void> {
  if (!active) return;
  const normalizedOrigin = normalizeHttpOrigin(siteOrigin);
  if (!normalizedOrigin) throw new Error('CRON_LOGIN_WALL_ORIGIN_INVALID');
  if (active.definition.metadata?.loginPassThroughOrigin === normalizedOrigin) return;
  const updated: CronJobDefinition = {
    ...active.definition,
    metadata: {
      ...(active.definition.metadata ?? {}),
      loginPassThroughOrigin: normalizedOrigin,
    },
    updatedAt: updatedAt ?? Date.now(),
  };
  await persistJob(updated);
  active.definition = updated;
}

function normalizeHttpOrigin(value: string): string | undefined {
  const normalized = siteOriginFromUrl(value.trim());
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}
