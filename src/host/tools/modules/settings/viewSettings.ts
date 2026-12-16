import type { ToolModule } from '../../../protocol/tools';
import { getConfigService } from '../../../services/core/configService';
import { AGENT_SETTINGS } from '../../../services/settings/agentSettings';
import { viewSettingsSchema as schema } from './viewSettings.schema';

const SHORTCUT_PREFIX = 'keybindings.';

export const viewSettingsModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler: () => ({
    schema,
    async execute(args) {
      const settings = getConfigService().getSettings();
      const prefix = typeof args.prefix === 'string' ? args.prefix.trim() : '';
      const matched = AGENT_SETTINGS.filter((setting) => setting.key.startsWith(prefix));
      if (matched.length === 0) {
        return { ok: false, error: `No changeable setting starts with "${prefix}". Call view_settings without prefix to see all of them.`, code: 'NOT_FOUND' };
      }
      const isShortcut = (key: string) => key.startsWith(SHORTCUT_PREFIX);
      const lines = matched.filter((setting) => prefix || !isShortcut(setting.key)).map((setting) => (
        isShortcut(setting.key)
          ? `${setting.key} = ${JSON.stringify(setting.read(settings))}`
          : `${setting.key} = ${JSON.stringify(setting.read(settings))}\n  ${setting.description}. Allowed: ${setting.allowed(settings)}`
      ));
      if (!prefix) lines.push(`Shortcuts: call view_settings with prefix "keybindings" (${matched.filter((setting) => isShortcut(setting.key)).length} keys).`);
      else if (matched.some((setting) => isShortcut(setting.key))) lines.push('Shortcut values: a string such as "Cmd+Shift+K", or null to turn it off.');
      return { ok: true, output: lines.join('\n') };
    },
  }),
};
