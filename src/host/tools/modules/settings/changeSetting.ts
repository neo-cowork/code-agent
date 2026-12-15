import type { ToolModule, ToolResult } from '../../../protocol/tools';
import { getPermissionModeManager } from '../../../permissions/modes';
import { isEmergencyStopActive } from '../../../security/emergencyStop';
import { getConfigService } from '../../../services/core/configService';
import { findAgentSetting } from '../../../services/settings/agentSettings';
import { applySettingsUpdate } from '../../../services/settings/applySettingsUpdate';
import { changeSettingSchema as schema } from './changeSetting.schema';

interface Change { key: string; before: unknown; after: unknown }

// ponytail: 撤销栈只在内存，重启后清空；要跨重启撤销再落盘。
const changesBySession = new Map<string, Change[]>();

function fail(code: string, error: string): ToolResult<string> {
  return { ok: false, error, code };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 这张工具不弹卡，所以凡是「用户不在场」或「用户要求别动东西」的场合都在这里拦。 */
function blockedReason(sessionId: string): string | undefined {
  const modes = getPermissionModeManager();
  if (isEmergencyStopActive()) return 'Emergency stop is active; nothing can be changed.';
  if (modes.isUnattendedSession(sessionId)) return 'Settings can only be changed while the user is present, not in scheduled or background runs.';
  if (['readOnly', 'plan', 'dontAsk'].includes(modes.getModeForSession(sessionId))) return 'This conversation does not allow changes; the user can change the setting in Settings.';
  return undefined;
}

export const changeSettingModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler: () => ({
    schema,
    async execute(args, ctx) {
      const blocked = blockedReason(ctx.sessionId);
      if (blocked) return fail('NOT_ALLOWED', blocked);

      const configService = getConfigService();
      const settings = configService.getSettings();
      const history = changesBySession.get(ctx.sessionId) ?? [];
      const last = history.at(-1);
      const undo = args.undo === true;
      if (undo && !last) return fail('NOTHING_TO_UNDO', 'You have not changed any setting in this conversation since Neo started.');

      const setting = findAgentSetting(undo ? last?.key : args.key);
      if (!setting) {
        return fail('NOT_CHANGEABLE', `"${String(args.key)}" cannot be changed from chat. Call view_settings for what can; for anything else tell the user to open Settings and change it there.`);
      }
      const before = setting.read(settings);
      if (undo && !same(before, last?.after)) {
        return fail('CHANGED_SINCE', `${setting.key} was changed again after your change (now ${JSON.stringify(before)}), so it was left alone. Ask the user which value they want.`);
      }
      if (!undo && args.value === undefined) return fail('INVALID_ARGS', 'value is required');

      let patch;
      try {
        patch = setting.plan(undo ? last?.before : args.value, settings, undo);
      } catch (error) {
        return fail('INVALID_VALUE', error instanceof Error ? error.message : String(error));
      }
      await applySettingsUpdate(configService, patch);

      const after = setting.read(configService.getSettings());
      if (undo) history.pop();
      else if (!same(before, after)) changesBySession.set(ctx.sessionId, [...history, { key: setting.key, before, after }]);
      return {
        ok: true,
        output: same(before, after)
          ? `${setting.key} is already ${JSON.stringify(after)}; nothing changed.`
          : `${setting.key}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}. Tell the user what changed in plain words${undo ? '' : ' and that they can ask you to undo it'}.`,
        meta: { key: setting.key, before, after, changed: !same(before, after) },
      };
    },
  }),
};
