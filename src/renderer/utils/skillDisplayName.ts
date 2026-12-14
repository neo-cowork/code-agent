import { resolveSkillName } from '@shared/resolveSkillName';
import type { Language } from '../i18n';
import { capabilityHubEn, capabilityHubZh } from '../i18n/capabilityHub';

// Skill calls can carry a plugin ID instead of a skill catalog name.
export function skillDisplayName(name: string | undefined, language: Language, fallback: string): string {
  const { builtinPlugins } = (language === 'zh' ? capabilityHubZh : capabilityHubEn).capabilityPackages;
  if (name && Object.hasOwn(builtinPlugins, name)) {
    return builtinPlugins[name as keyof typeof builtinPlugins].name || fallback;
  }
  const label = resolveSkillName(name, language, fallback);
  return label.startsWith('builtin.') ? fallback : label;
}
