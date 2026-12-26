import { resolveSkillName } from '@shared/resolveSkillName';
import type { Language, Translations } from '../i18n';
import { capabilityHubEn, capabilityHubZh } from '../i18n/capabilityHub';

// Unresolved namespaced IDs are internal. Keep plain user skill names such as my-notes.
function isPluginId(value: string): boolean {
  return value.startsWith('builtin.') || /^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+$/u.test(value);
}

// Skill calls can carry a plugin ID instead of a skill catalog name.
export function skillDisplayName(name: string | undefined, language: Language, t: Partial<Pick<Translations, 'capabilityPackages'>>, fallback: string): string {
  // Session replay may supply only tool-step translations.
  const { builtinPlugins } = t.capabilityPackages ?? (language === 'zh' ? capabilityHubZh : capabilityHubEn).capabilityPackages;
  if (name && Object.hasOwn(builtinPlugins, name)) {
    const displayName = builtinPlugins[name as keyof typeof builtinPlugins]?.name;
    if (displayName && !isPluginId(displayName)) return displayName;
  }
  const label = resolveSkillName(name, language, fallback);
  return isPluginId(label) ? fallback : label;
}
