import type { Translations } from '../../../../i18n';

export function getPluginDisplayName(
  { id, name }: { id: string; name: string },
  { builtinPlugins }: Translations['capabilityPackages'],
): string {
  // An ID such as "toString" must not match an inherited property.
  const localized = Object.hasOwn(builtinPlugins, id)
    ? builtinPlugins[id as keyof typeof builtinPlugins]
    : undefined;
  return localized?.name ?? name;
}
