import { createLogger } from '../../../services/infra/logger';
import type { ShellBridgeClient } from '../shellBridge/client';
import { resolveHelperAppDir } from './cuaHelperGrantBridge';

const logger = createLogger('EnvAssistPermissionGuide');

/** Settings panes whose app list accepts a dropped .app. */
const GUIDE_PANES = new Set(['accessibility', 'screenCapture']);

/**
 * The desktop shell's drag panel: opens the Privacy pane and floats the app icon under it, so the user drops it into the
 * list instead of hunting for the app. It never raises a grant dialog and never grants anything itself.
 */
export interface PermissionGuide {
  /** True when the shell opened the pane; false means the caller opens plain Settings. */
  show(pane: string, identity: 'neo' | 'helper'): Promise<boolean>;
  /** Only the host can read the helper's grant, so it closes that pane's panel; the shell closes Neo's own by itself. */
  hide(pane: string): Promise<void>;
}

export function createShellPermissionGuide(
  client: ShellBridgeClient,
  helperAppDir: () => Promise<string | null> = resolveHelperAppDir,
): PermissionGuide {
  return {
    async show(pane, identity) {
      if (!GUIDE_PANES.has(pane)) return false;
      try {
        const appPath = identity === 'helper' ? await helperAppDir() : undefined;
        // Offering Neo's icon for the helper's grant would authorize the wrong app.
        if (appPath === null) {
          logger.warn('permission_guide:helper_bundle_missing', { pane });
          return false;
        }
        const response = await client.post<{ opened?: boolean }>('/v1/guide/show', { pane, ...(appPath ? { appPath } : {}) });
        return response?.opened === true;
      } catch (error) {
        logger.warn('permission_guide:show_failed', { pane, identity, error: error instanceof Error ? error.message : String(error) });
        return false;
      }
    },
    async hide(pane) {
      try { await client.post('/v1/guide/hide', { pane }); } catch (error) {
        logger.warn('permission_guide:hide_failed', { pane, error: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}
