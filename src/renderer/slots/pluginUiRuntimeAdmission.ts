import { PLUGIN_UI_ERROR_CODES, PluginUiLoadError } from '../i18n/pluginUiErrors';

const allowedLocationsByPlugin = new Map<string, ReadonlySet<string>>();

export function setPluginUiRuntimeAdmission(
  pluginId: string,
  allowedLocations: readonly string[],
): void {
  allowedLocationsByPlugin.set(pluginId, new Set(allowedLocations));
}

export function clearPluginUiRuntimeAdmission(pluginId: string): void {
  allowedLocationsByPlugin.delete(pluginId);
}

export function assertPluginUiRuntimeAdmission(pluginId: string, location: string): void {
  const allowed = allowedLocationsByPlugin.get(pluginId);
  if (allowed && !allowed.has(location)) {
    throw new PluginUiLoadError(PLUGIN_UI_ERROR_CODES.UNAUTHORIZED_SLOT);
  }
}
