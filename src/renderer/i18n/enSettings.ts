// ============================================================================
// Settings namespace translations (en) — 装配器（分域模块见 enSettingsCore/Models/Work/System）
// ============================================================================

import { enAdminSettings } from './adminSettings';
import { enSettingsCore } from './enSettingsCore';
import { enSettingsModels } from './enSettingsModels';
import { enSettingsWork } from './enSettingsWork';
import { enSettingsSystem } from './enSettingsSystem';
import { enSettingsExternalImport } from './enSettingsExternalImport';
import { enSettingsExternalImportMcp } from './enSettingsExternalImportMcp';
import { enSettingsMcpOAuthRestore } from './enSettingsMcpOAuthRestore';
import { enSettingsMcpPersonalAccount } from './enSettingsMcpPersonalAccount';
import { enSettingsPrivacyReceipt } from './enSettingsPrivacyReceipt';
import { enSettingsMeeting } from './settingsMeeting';
import { enSettingsMemoryTidy } from './enSettingsMemoryTidy';

export const enSettings = {
    title: 'Settings',
    backToApp: 'Back to app',
    searchPlaceholder: 'Search settings...',
    searchNoResults: 'No matching settings',
  ...enSettingsCore,
  admin: enAdminSettings,
  ...enSettingsModels,
  ...enSettingsWork,
  ...enSettingsSystem,
  ...enSettingsExternalImport,
  ...enSettingsExternalImportMcp,
  ...enSettingsMcpOAuthRestore,
  ...enSettingsMcpPersonalAccount,
  ...enSettingsPrivacyReceipt,
  ...enSettingsMeeting,
  ...enSettingsMemoryTidy,
};
