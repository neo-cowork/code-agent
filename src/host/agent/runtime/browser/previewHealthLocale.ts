import type { PreviewHealthLocale } from '../../../../shared/i18n/previewHealth';
import { getConfigService } from '../../../services/core/configService';
import { createLogger } from '../../../services/infra/logger';

const logger = createLogger('PreviewHealthLocale');

export function readPreviewHealthLocale(): PreviewHealthLocale {
  try {
    const language = getConfigService().getSettings()?.ui?.language;
    if (language === 'en' || language === 'zh') return language;
    logger.warn('ui.language missing or invalid, falling back to zh', {
      reason: 'missing_or_invalid_ui_language',
      language,
    });
    return 'zh';
  } catch (error) {
    logger.warn('ui.language unreadable, falling back to zh', {
      reason: 'config_read_failed',
      error: error instanceof Error ? error.message : String(error),
    });
    return 'zh';
  }
}
