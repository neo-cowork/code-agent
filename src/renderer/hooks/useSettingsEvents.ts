// ============================================================================
// 设置在别处改了（对话里让 Neo 改、直接编辑 config.json）→ 界面立刻跟上。
// 设置页自己保存也会收到同一事件：各 setter 幂等；模型例外，见 applyDefaultModelChange。
// ============================================================================
import { useEffect, useRef } from 'react';
import type { AppSettings } from '@shared/contract';
import { DEFAULT_SPEECH_INPUT_SETTINGS, VOICE_INPUT_SETTINGS_UPDATED_EVENT } from '@shared/contract';
import type { SettingsEvent } from '@shared/contract/settingsEvents';
import { VOICE_LIVE_SETTINGS_UPDATED_EVENT } from '@shared/contract/voice';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { getCurrentKeybindingPlatform, mergeKeybindingsWithDefaults } from '@shared/keybindings';
import { interpolate } from '../i18n/interpolate';
import { useDesignStore } from '../components/design/designStore';
import ipcService from '../services/ipcService';
import { applyDefaultModelChange } from '../services/modelSettings';
import { invokeNativeCommandAction, isNativeCommandRuntimeAvailable } from '../services/nativeCommandFacade';
import { useAppStore } from '../stores/appStore';
import { useAppshotsStore } from '../stores/appshotsStore';
import { applyFontSizeBase } from '../utils/fontSize';
import { createLogger } from '../utils/logger';
import { useI18n } from './useI18n';
import { emitKeybindingsChanged } from './useKeybindingsSettings';
import type { Theme } from './useTheme';
import { toast } from './useToast';

const logger = createLogger('SettingsEvents');

async function applyChangedSettings(changed: ReadonlyArray<keyof AppSettings>, setTheme: (theme: Theme) => void): Promise<void> {
  const settings = await ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
  if (!settings) return;
  if (changed.includes('ui')) {
    const { setLanguage, setDisclosureLevel, setDeveloperMode } = useAppStore.getState();
    setTheme(settings.ui.theme);
    setLanguage(settings.ui.language);
    applyFontSizeBase(settings.ui.fontSize);
    if (settings.ui.disclosureLevel) setDisclosureLevel(settings.ui.disclosureLevel);
    setDeveloperMode(settings.ui.developerMode === true);
  }
  if (changed.includes('models')) applyDefaultModelChange(settings);
  if (changed.includes('design')) {
    useDesignStore.getState().applyDefaultModels({
      image: settings.design?.defaultImageModelId,
      video: settings.design?.defaultVideoModelId,
    });
  }
  if (changed.includes('keybindings')) {
    emitKeybindingsChanged(mergeKeybindingsWithDefaults(settings.keybindings, getCurrentKeybindingPlatform()));
  }
  if (changed.includes('voice')) window.dispatchEvent(new CustomEvent(VOICE_LIVE_SETTINGS_UPDATED_EVENT));
  if (changed.includes('speech')) {
    window.dispatchEvent(new CustomEvent(VOICE_INPUT_SETTINGS_UPDATED_EVENT, {
      detail: { ...DEFAULT_SPEECH_INPUT_SETTINGS, ...settings.speech },
    }));
  }
  if (changed.includes('appshots')) {
    const target = settings.appshots?.targetSession ?? 'current';
    useAppshotsStore.getState().setTargetSession(target);
    if (isNativeCommandRuntimeAvailable()) {
      await invokeNativeCommandAction('setAppshotsTargetSession', { newSession: target === 'new' });
      await invokeNativeCommandAction('setAppshotsEnabled', { enabled: settings.appshots?.enabled !== false });
    }
  }
}

export function useSettingsEvents(setTheme: (theme: Theme) => void): void {
  const { t } = useI18n();
  // 启动时没读出设置文件：那一刻界面还没连上，收不到广播，所以连上后主动问一次。
  const startupFileChecked = useRef(false);
  useEffect(() => {
    if (startupFileChecked.current) return;
    let stale = false;
    void ipcService.invokeDomain<boolean>(IPC_DOMAINS.SETTINGS, 'isConfigFileUnreadable').then((unreadable) => {
      if (stale) return;
      startupFileChecked.current = true;
      if (unreadable === true) toast.error(t.notices.settingsFile.startedWithDefaults, undefined, 0);
    }).catch((error) => logger.warn('Failed to check settings file', { error: String(error) }));
    return () => { stale = true; };
  }, [t]);
  useEffect(() => {
    const apply = (changed: ReadonlyArray<keyof AppSettings>) => {
      void applyChangedSettings(changed, setTheme).catch((error) => {
        logger.warn('Failed to apply changed settings', { error: error instanceof Error ? error.message : String(error) });
      });
    };
    // 默认生图/生视频模型没有别的启动加载路径，在这里先套用一次；其余设置各有自己的启动加载
    apply(['design']);
    const unsubscribe = ipcService.on(IPC_CHANNELS.SETTINGS_EVENT, (event: SettingsEvent) => {
      if (event.type === 'updated') {
        apply(event.changed);
        return;
      }
      const copy = t.notices.settingsFile;
      const fields = event.problems.map((problem) => problem.path).filter(Boolean).join(', ');
      const message = event.problems.some((problem) => problem.kind === 'syntax')
        ? copy.unreadable
        : interpolate(event.rejected ? copy.wrongType : copy.unknownField, { fields });
      if (event.rejected) toast.error(message);
      else toast.warning(message);
    });
    return () => unsubscribe?.();
  }, [setTheme, t]);
}
