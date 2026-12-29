import { ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../shared/constants/envAssist';
import { explicitNativeConnectorIntent } from '../../shared/nativeConnectorIntent';
import { isScheduleTaskChatIntent } from '../app/scheduleTaskChatIntent';
import { getConfigService } from '../services/core/configService';
import { logger } from '../services/infra/logger';
import { getConnectorRegistry } from './registry';

// Settings can change between turns. Refresh the cache before the synchronous tool filters read it.
export async function refreshDeniedNativeConnectors(prompt: string): Promise<void> {
  const intents = explicitNativeConnectorIntent(prompt, isScheduleTaskChatIntent(prompt));
  await Promise.all(intents.map(async id => {
    if (id !== 'mail' && id !== 'reminders') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!getConfigService().getSettings().connectors?.enabledNative?.includes(id)) return;
      const connector = getConnectorRegistry().get(id);
      const cached = connector?.getCachedStatus?.();
      if (!connector || cached?.readiness !== 'failed' || cached.errorCode !== 'not_authorized'
        || cached.detailCode === 'awaiting_permission') return;

      await Promise.race([
        connector.getStatus(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      logger.warn(`Failed to refresh ${id} authorization`, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }));
}
