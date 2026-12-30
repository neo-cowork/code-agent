import { ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../shared/constants/envAssist';
import { explicitNativeConnectorIntent } from '../../shared/nativeConnectorIntent';
import { isScheduleTaskChatIntent } from '../app/scheduleTaskChatIntent';
import { isNativeAutomationTarget } from '../permissions/envAssist/nativeToolPermission';
import { getConfigService } from '../services/core/configService';
import { logger } from '../services/infra/logger';
import { refreshPhotosConnectorAuthorization } from './native/photos';
import { getConnectorRegistry } from './registry';

const PHOTOS_INTENT_RE = /照片|相册|图库|\bphotos?\b|\balbums?\b/i;
// Bare retry/continue replies only (never unrelated sentences like "continue writing my report" or "check my mail again").
const BARE_RETRY_PROMPT_RE = /^(?:(?:好(?:的)?|行|可以|嗯)[，,\s]*)?(?:重试|再试(?:一次|一下)?|继续|我?(?:已|已经)?(?:允许|授权|开好)了?(?:[，,\s]*(?:继续|重试|再试(?:一次|一下)?))?)[。！!？?.\s]*$|^(?:(?:ok(?:ay)?|yes|done)[,!\s]+)?(?:retry|try\s+again|continue)[.!\s]*$/i;

// Settings can change between turns. Refresh the cache before the synchronous tool filters read it.
export async function refreshDeniedNativeConnectors(prompt: string): Promise<void> {
  const intents: string[] = [...explicitNativeConnectorIntent(prompt, isScheduleTaskChatIntent(prompt))];
  const explicitPhotosIntent = PHOTOS_INTENT_RE.test(prompt);
  const bareRetryPrompt = BARE_RETRY_PROMPT_RE.test(prompt.trim());
  if (explicitPhotosIntent || bareRetryPrompt) {
    intents.push('photos');
  }
  await Promise.all(intents.map(async id => {
    if (!isNativeAutomationTarget(id)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    try {
      if (!getConfigService().getSettings().connectors?.enabledNative?.includes(id)) return;
      const connector = getConnectorRegistry().get(id);
      const cached = connector?.getCachedStatus?.();
      const isPhotosAwaiting = id === 'photos' && cached?.detailCode === 'awaiting_permission';
      const isDenied = cached?.errorCode === 'not_authorized' && cached.detailCode !== 'awaiting_permission';
      if (!connector || cached?.readiness !== 'failed' || (!isDenied && !isPhotosAwaiting)) return;

      await Promise.race([
        id === 'photos'
          ? refreshPhotosConnectorAuthorization({ signal: controller.signal })
          : connector.getStatus(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('timeout'));
          }, ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      logger.warn(`Failed to refresh ${id} authorization`, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }));
}
