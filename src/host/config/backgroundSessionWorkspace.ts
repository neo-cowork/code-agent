import type { AppSettings } from '../../shared/contract';
import { createLogger } from '../services/infra/logger';
import { isPlannedSessionWorkDirectory, planSessionWorkDirectory } from './sessionWorkDirectory';
import { listSessionWorkDirectoryReservations } from './sessionWorkDirectoryReservations';

const logger = createLogger('BackgroundSessionWorkspace');

export async function resolveBackgroundSessionWorkspace(
  current: string | undefined,
  settings: AppSettings,
  sessionTitle: string,
  source: 'role-wake' | 'meeting-minutes',
): Promise<string | undefined> {
  if (!current || !isPlannedSessionWorkDirectory(current)) {
    return current
      ?? process.env.CODE_AGENT_WORKING_DIR?.trim()
      ?? settings.workspace?.pinnedDirectory
      ?? settings.workspace?.recentDirectories?.[0]
      ?? settings.workspace?.defaultDirectory;
  }

  // The chat can recycle its empty folder even before the background session starts.
  let reservedPaths: string[] = [];
  try {
    reservedPaths = await listSessionWorkDirectoryReservations();
  } catch (error) {
    logger.warn('Background session workspace reservations unavailable', { source, error: String(error) });
  }
  return planSessionWorkDirectory({
    sessionTitle,
    language: settings.ui?.language,
    reservedPaths: [...reservedPaths, current],
  });
}
