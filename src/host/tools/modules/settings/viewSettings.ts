import type { ToolModule } from '../../../protocol/tools';
import { getConfigService } from '../../../services/core/configService';
import { AGENT_SETTINGS } from '../../../services/settings/agentSettings';
import { viewSettingsSchema as schema } from './viewSettings.schema';

const SHORTCUT_PREFIX = 'keybindings.';

// Keep these paths aligned with the desktop notification status row (tested against renderer i18n).
const taskAlerts = {
  zh: '任务完成通知没有应用内开关。仅 macOS 桌面版在「设置 → 权限与安全 → 系统通知」显示状态，网页版不显示这一行。通知已获授权时不显示「打开系统设置」按钮。要关闭 Agent Neo 的所有系统通知，请直接前往 macOS「系统设置 → 通知 → Agent Neo」。',
  en: 'Task completion notifications have no in-app switch. On macOS desktop only, Settings → Permissions & security → System notifications shows the status. The web version does not show this row. The “Open system settings” button is hidden when notifications are allowed. To turn off all Agent Neo system notifications, go directly to macOS System Settings → Notifications → Agent Neo.',
};

const lookupLimit = 'For task alerts, give the verified macOS route above as plain text without links even though the current status is unknown. Settings not listed here, including the current system notification status, cannot be read from chat. Do not name a Settings page or switch not shown here. Tell the user you cannot verify it.';

export const viewSettingsModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler: () => ({
    schema,
    async execute(args) {
      const settings = getConfigService().getSettings();
      const prefix = typeof args.prefix === 'string' ? args.prefix.trim() : '';
      const matched = AGENT_SETTINGS.filter((setting) => setting.key.startsWith(prefix));
      const guidance = [taskAlerts[settings.ui.language], lookupLimit].join('\n');
      if (matched.length === 0) {
        return { ok: false, error: `No changeable setting starts with "${prefix}". Call view_settings without prefix to see all of them.\n${guidance}`, code: 'NOT_FOUND' };
      }
      const isShortcut = (key: string) => key.startsWith(SHORTCUT_PREFIX);
      const lines = matched.filter((setting) => prefix || !isShortcut(setting.key)).map((setting) => (
        isShortcut(setting.key)
          ? `${setting.key} = ${JSON.stringify(setting.read(settings))}`
          : `${setting.key} = ${JSON.stringify(setting.read(settings))}\n  ${setting.description}. Allowed: ${setting.allowed(settings)}`
      ));
      if (!prefix) lines.push(`Shortcuts: call view_settings with prefix "keybindings" (${matched.filter((setting) => isShortcut(setting.key)).length} keys).`);
      else if (matched.some((setting) => isShortcut(setting.key))) lines.push('Shortcut values: a string such as "Cmd+Shift+K", or null to turn it off.');
      lines.push(guidance);
      return { ok: true, output: lines.join('\n') };
    },
  }),
};
