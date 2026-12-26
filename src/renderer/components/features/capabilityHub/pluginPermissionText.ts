import type { CapabilityPackagePermission } from '@shared/contract/capabilityPackage';
import { languages } from '../../../i18n';
import { useAppStore } from '../../../stores/appStore';

export interface PluginPermissionText {
  colon?: string;
  labels: Record<CapabilityPackagePermission, string>;
  descriptions: Record<CapabilityPackagePermission, string>;
  optionalSuffix: string;
}

export interface PluginPermissionEntry {
  permission: CapabilityPackagePermission;
  optional?: boolean;
}

export function formatPluginPermissionLabel(
  entry: PluginPermissionEntry,
  text: PluginPermissionText,
): string {
  return `${text.labels[entry.permission]}${entry.optional ? text.optionalSuffix : ''}`;
}

export function formatPluginPermissionDescription(
  entry: PluginPermissionEntry,
  text: PluginPermissionText,
): string {
  const colon = text.colon ?? languages[useAppStore.getState().language].punctuation.colon;
  return `${formatPluginPermissionLabel(entry, text)}${colon}${text.descriptions[entry.permission]}`;
}
