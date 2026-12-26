import type { AppSettings } from '@shared/contract';
import { DEFAULT_PROVIDER, DEFAULT_MODEL, getProviderEndpointForProtocol } from '@shared/constants';
import { fallbackModelForProvider } from '@shared/modelRuntime';
import { resolveConfiguredDefaultProvider } from '@shared/modelDefaults';
import { IPC_DOMAINS } from '@shared/ipc';
import { useAppStore } from '../stores/appStore';
import ipcService from './ipcService';
import { applyRendererPrivacyFlags, readReportedTelemetryEnv, resolvePrivacyFlags } from '../observability/privacyFlags';

const defaultModelOf = (settings: AppSettings) => {
  const provider = resolveConfiguredDefaultProvider(settings.models, DEFAULT_PROVIDER);
  return `${provider}/${settings.models.providers?.[provider]?.model ?? ''}`;
};
let appliedDefaultModel: string | undefined;

/**
 * 设置在别处改了之后套用默认模型。appStore.modelConfig 同时是模型设置页的编辑态，重置它会切走
 * 正在编辑的服务商、丢掉没保存的密钥，所以只在默认模型真的变了、且设置页没开着时才动。
 */
export function applyDefaultModelChange(settings: AppSettings): void {
  if (useAppStore.getState().showSettings || defaultModelOf(settings) === appliedDefaultModel) return;
  applyModelSettings(settings);
}

/** Both startup and an explicit retry apply the same configured model defaults. */
export function applyModelSettings(settings: AppSettings | undefined): void {
  if (settings?.models) {
    appliedDefaultModel = defaultModelOf(settings);
    const provider = resolveConfiguredDefaultProvider(settings.models, DEFAULT_PROVIDER);
    const config = settings.models.providers?.[provider];
    if (config) {
      const model = config.model || fallbackModelForProvider(provider, settings) || DEFAULT_MODEL;
      const modelSettings = config.models?.[model];
      useAppStore.getState().setModelConfig({
        provider, model, apiKey: config.apiKey || '',
        baseUrl: config.baseUrl || getProviderEndpointForProtocol(provider, config.protocol) || '',
        protocol: config.protocol,
        temperature: config.temperature ?? 0.7,
        maxTokens: modelSettings?.maxTokens ?? config.maxTokens ?? 4096,
        capabilities: modelSettings?.capabilities,
      });
    }
  }
  const hostHomeDir = typeof settings?.hostHomeDir === 'string' && settings.hostHomeDir.trim()
    ? settings.hostHomeDir.trim()
    : undefined;
  useAppStore.setState(hostHomeDir ? { settingsLoaded: true, hostHomeDir } : { settingsLoaded: true });
}

/** User initiated recovery; reject on failure and keep the unconfirmed placeholder. */
export async function loadModelSettings(): Promise<void> {
  const settings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
  applyRendererPrivacyFlags(resolvePrivacyFlags(settings, readReportedTelemetryEnv()));
  applyModelSettings(settings);
}
