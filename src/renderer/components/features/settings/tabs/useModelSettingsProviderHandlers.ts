import { useCallback } from 'react';
import type {
  ModelConfig,
  ModelProviderProtocol,
  ModelProviderSettings,
  ProxyMode,
} from '@shared/contract';
import { getProviderEndpointForProtocol } from '@shared/constants';
import type { Translations } from '../../../../i18n';
import { toast } from '../../../../hooks/useToast';

export function useModelSettingsProviderHandlers(args: {
  config: ModelConfig;
  onChange: (config: ModelConfig) => void;
  registryEndpoint: string;
  markDirty: () => void;
  patchCurrentProviderConfig: (patch: Partial<ModelProviderSettings>) => void;
  modelText: Translations['settings']['model'];
}) {
  const {
    config,
    onChange,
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
    handleProviderProtocolChange,
  };
}
