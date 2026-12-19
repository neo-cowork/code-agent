import { useCallback } from 'react';
import type {
  ModelConfig,
  ModelProviderProtocol,
  ModelProviderSettings,
  ProxyMode,
} from '@shared/contract';
import { getProviderEndpointForProtocol } from '@shared/constants';
import { validateProviderIcon } from '@shared/modelRuntime';
import type { Translations } from '../../../../i18n';
import { toast } from '../../../../hooks/useToast';
import { saveProviderIconAssetFromDataUrl } from '../../../../utils/providerIconAssets';
import {
  describeProviderIconValidationError,
  isProviderIdentityManaged,
} from './ModelSettings.helpers';

export function useModelSettingsProviderHandlers(args: {
  config: ModelConfig;
  onChange: (config: ModelConfig) => void;
  currentProviderConfig?: ModelProviderSettings;
  registryEndpoint: string;
  markDirty: () => void;
  patchCurrentProviderConfig: (patch: Partial<ModelProviderSettings>) => void;
  modelText: Translations['settings']['model'];
}) {
  const {
    config,
    onChange,
    currentProviderConfig,
    registryEndpoint,
    markDirty,
    patchCurrentProviderConfig,
    modelText,
  } = args;

  const handleBaseUrlChange = useCallback((value: string) => {
    markDirty();
    patchCurrentProviderConfig({ baseUrl: value });
    onChange({ ...config, baseUrl: value });
  }, [config, markDirty, onChange, patchCurrentProviderConfig]);

  const handleMaxConcurrentChange = useCallback((value: number | undefined) => {
    markDirty();
    patchCurrentProviderConfig({ maxConcurrent: value });
  }, [markDirty, patchCurrentProviderConfig]);

  const handleProxyModeChange = useCallback((mode: ProxyMode) => {
    markDirty();
    patchCurrentProviderConfig({ proxyMode: mode });
  }, [markDirty, patchCurrentProviderConfig]);

  const handleCapacityAutoSwitchChange = useCallback((enabled: boolean) => {
    markDirty();
    patchCurrentProviderConfig({ capacityAutoSwitch: enabled });
  }, [markDirty, patchCurrentProviderConfig]);

  const handleResetOfficialEndpoint = useCallback(() => {
    if (!registryEndpoint) {
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ baseUrl: registryEndpoint });
    onChange({ ...config, baseUrl: registryEndpoint });
    toast.success(modelText.toast.officialEndpointRestored);
  }, [config, markDirty, modelText.toast.officialEndpointRestored, onChange, patchCurrentProviderConfig, registryEndpoint]);

  const handleDisplayNameChange = useCallback((value: string) => {
    if (isProviderIdentityManaged(currentProviderConfig)) {
      toast.warning(modelText.toast.managedNameWarning);
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ displayName: value });
  }, [currentProviderConfig, markDirty, modelText.toast.managedNameWarning, patchCurrentProviderConfig]);

  const handleProviderIconChange = useCallback((value: string) => {
    if (isProviderIdentityManaged(currentProviderConfig)) {
      toast.warning(modelText.toast.managedIconWarning);
      return;
    }
    const result = validateProviderIcon(value);
    if (!result.valid) {
      toast.warning(describeProviderIconValidationError(result, modelText.helpers) ?? modelText.toast.invalidIconFallback);
      return;
    }
    markDirty();
    patchCurrentProviderConfig({ icon: result.normalized });
  }, [currentProviderConfig, markDirty, modelText.helpers, modelText.toast.invalidIconFallback, modelText.toast.managedIconWarning, patchCurrentProviderConfig]);

  const handleProviderIconImageUpload = useCallback(async (dataUrl: string) => {
    const result = await saveProviderIconAssetFromDataUrl({
      provider: config.provider,
      dataUrl,
    });
    toast.success(modelText.toast.iconSaved);
    return result.icon;
  }, [config.provider, modelText.toast.iconSaved]);

  const handleProviderFavoriteChange = useCallback((favorite: boolean) => {
    markDirty();
    patchCurrentProviderConfig({ favorite });
  }, [markDirty, patchCurrentProviderConfig]);

  const handleProviderProtocolChange = useCallback((protocol: ModelProviderProtocol) => {
    markDirty();
    patchCurrentProviderConfig({ protocol });
    if (config.provider === 'longcat') {
      const baseUrl = getProviderEndpointForProtocol(config.provider, protocol) || config.baseUrl;
      patchCurrentProviderConfig({ protocol, baseUrl });
      onChange({ ...config, protocol, baseUrl });
      return;
    }
    onChange({ ...config, protocol });
  }, [config, markDirty, onChange, patchCurrentProviderConfig]);

  return {
    handleBaseUrlChange,
    handleMaxConcurrentChange,
    handleProxyModeChange,
    handleCapacityAutoSwitchChange,
    handleResetOfficialEndpoint,
    handleDisplayNameChange,
    handleProviderIconChange,
    handleProviderIconImageUpload,
    handleProviderFavoriteChange,
    handleProviderProtocolChange,
  };
}
