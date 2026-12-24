// ============================================================================
// Settings namespace translations (zh) — 装配器（分域模块见 zhSettingsCore/Models/Work/System）
// ============================================================================

import { zhAdminSettings } from './adminSettings';
import { zhSettingsCore } from './zhSettingsCore';
import { zhSettingsModels } from './zhSettingsModels';
import { zhSettingsWork } from './zhSettingsWork';
import { zhSettingsSystem } from './zhSettingsSystem';
import { zhSettingsExternalImport } from './zhSettingsExternalImport';
import { zhSettingsExternalImportMcp } from './zhSettingsExternalImportMcp';
import { zhSettingsMcpOAuthRestore } from './zhSettingsMcpOAuthRestore';
import { zhSettingsMcpPersonalAccount } from './zhSettingsMcpPersonalAccount';
import { zhSettingsPrivacyReceipt } from './zhSettingsPrivacyReceipt';
import { zhSettingsMeeting } from './settingsMeeting';
import { zhSettingsMemoryTidy } from './zhSettingsMemoryTidy';

export const zhSettings = {
    title: '设置',
    backToApp: '返回应用',
    searchPlaceholder: '搜索设置…',
    searchNoResults: '未找到匹配的设置项',
  ...zhSettingsCore,
  admin: zhAdminSettings,
  ...zhSettingsModels,
  ...zhSettingsWork,
  ...zhSettingsSystem,
  ...zhSettingsExternalImport,
  ...zhSettingsExternalImportMcp,
  ...zhSettingsMcpOAuthRestore,
  ...zhSettingsMcpPersonalAccount,
  ...zhSettingsPrivacyReceipt,
  ...zhSettingsMeeting,
  ...zhSettingsMemoryTidy,
};
