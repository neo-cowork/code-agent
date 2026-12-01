// ============================================================================
// ProviderStatusNotice - Listens for provider fallback events and shows toast
// ============================================================================

import { useEffect } from 'react';
import { toast } from '../hooks/useToast';
import ipcService from '../services/ipcService';
import { IPC_CHANNELS, IPC_DOMAINS, type ProviderFallbackEvent } from '@shared/ipc';
import type { AppSettings, ModelFallbackStrategy } from '@shared/contract';
import { useI18n } from '../hooks/useI18n';
import type { Language, Translations } from '../i18n';
import { resolveProviderIdLabel, type ProviderDisplayNames } from '../i18n/providerDisplay';
import { useAppStore } from '../stores/appStore';
import { createLogger } from '../utils/logger';

const logger = createLogger('ProviderStatusNotice');

// T7：识图预处理全失败是两个新 category，语义上不是"从 A 切到 B"（没有目标模型），
// 走独立的 message + 「去设置」action，不套用 from/to 模板。
const VISION_UNAVAILABLE_CATEGORIES = new Set(['vision_no_key', 'vision_unavailable']);

export function formatVisionUnavailableToast(category: string, t: Translations): string {
  const pf = t.notices.providerFallback;
  return category === 'vision_no_key' ? pf.visionNoKeyToast : pf.visionUnavailableToast;
}

function fallbackCategoryLabel(category: string | undefined, pf: Translations['notices']['providerFallback']): string {
  switch (category) {
    case 'timeout':
      return pf.categoryTimeout;
    case 'quota':
      return pf.categoryQuota;
    case 'auth':
      return pf.categoryAuth;
    case 'rate_limit':
      return pf.categoryRateLimit;
    case 'provider_unavailable':
      return pf.categoryProviderUnavailable;
    case 'network':
      return pf.categoryNetwork;
    case 'artifact_response':
      return pf.categoryArtifactResponse;
    case 'model':
      return pf.categoryModel;
    default:
      return pf.categoryDefault;
  }
}

function fallbackStrategyLabel(strategy: ModelFallbackStrategy | undefined, pf: Translations['notices']['providerFallback']): string | null {
  if (!strategy) return null;
  const map: Record<ModelFallbackStrategy, string> = {
    'adaptive-provider-fallback': pf.strategyProvider,
    'adaptive-capability-fallback': pf.strategyCapability,
    'adaptive-main-task-recovery': pf.strategyMainTask,
  };
  return map[strategy];
}

export function formatProviderFallbackToast(
  event: ProviderFallbackEvent,
  t: Translations,
  language: Language,
  providerNames: ProviderDisplayNames,
): string {
  const pf = t.notices.providerFallback;
  const fromLabel = `${resolveProviderIdLabel(event.from.provider, providerNames, language)}/${event.from.model}`;
  const toLabel = `${resolveProviderIdLabel(event.to.provider, providerNames, language)}/${event.to.model}`;
  const categoryLabel = fallbackCategoryLabel(event.category, pf);
  const strategyLabel = fallbackStrategyLabel(event.strategy, pf);
  const action = event.strategy === 'adaptive-main-task-recovery' ? pf.actionRecovered : pf.actionSwitched;
  const values: Record<string, string> = { strategy: strategyLabel ?? '', from: fromLabel, category: categoryLabel, action, to: toLabel };
  // 一次替换完所有占位：用户起的服务名里带 {to} 这类字样时，不会被后面的占位替换改掉。
  return (strategyLabel ? pf.toastWithStrategy : pf.toastNoStrategy)
    .replace(/\{(strategy|from|category|action|to)\}/g, (placeholder, key: string) => values[key] ?? placeholder);
}

/**
 * Headless component that subscribes to provider_fallback events
 * and displays a toast notification when the model router falls back.
 */
export function ProviderStatusNotice(): null {
  const { t, language } = useI18n();
  const settingsOpen = useAppStore((state) => state.showSettings);
  // 启动和关掉设置时重读用户给自定义服务起的名字，聊天里的提示、错误卡、质量条、诊断都读这份。
  useEffect(() => {
    if (settingsOpen) return;
    let active = true;
    ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get')
      .then((settings) => {
        if (!active) return;
        const names: Record<string, string> = {};
        for (const [id, config] of Object.entries(settings?.models?.providers ?? {})) {
          const name = config?.displayName?.trim();
          if (name) names[id] = name;
        }
        useAppStore.setState({ providerDisplayNames: names });
      })
      .catch((error: unknown) => {
        // 读不到设置时保留上一份名字（下次关设置再读）；没起名的服务照样显示本地化的兜底名。
        logger.warn('Provider display names not refreshed', { error: error instanceof Error ? error.message : String(error) });
      });
    return () => { active = false; };
  }, [settingsOpen]);
  useEffect(() => {
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.PROVIDER_FALLBACK,
      (event: ProviderFallbackEvent) => {
        if (event.category && VISION_UNAVAILABLE_CATEGORIES.has(event.category)) {
          toast.warning(formatVisionUnavailableToast(event.category, t), {
            label: t.notices.providerFallback.visionSetupAction,
            onClick: () => useAppStore.getState().openSettingsTab('model'),
          });
          return;
        }
        toast.info(formatProviderFallbackToast(event, t, language, useAppStore.getState().providerDisplayNames));
      }
    );

    return () => {
      unsubscribe?.();
    };
  }, [t, language]);

  return null;
}
