import type { Translations } from '../i18n';

export function fileGlobStepLabel(
  pattern: string,
  copy: Translations['automationPresentation'],
  completedGlob: boolean,
): string | undefined {
  if (/^(?:\.\*|\^\.\*\$)$/.test(pattern)) return copy.browseFiles;
  if (/[^/]\.\*[^/]/.test(pattern)) return undefined;

  // Only a completed Glob identifies a file unambiguously. Other searches
  // retain their existing wildcard heuristic so content queries stay intact.
  if (completedGlob) {
    if (!/^[\p{L}\p{N}\p{M}\p{P}\p{S} ]+$/u.test(pattern)) return undefined;
    const name = pattern.slice(pattern.lastIndexOf('/') + 1);
    if (name && name !== '.' && name !== '..' && !/[*?[\]{}]/.test(name)) {
      return copy.findFile.replace('{name}', () => name);
    }
  } else if (!/[*?]/.test(pattern) || !/^[\w./{}[\],?*!-]+$/.test(pattern)) {
    return undefined;
  }

  const extension = /(?:^|\/)\*\.([a-z\d]+)$/i.exec(pattern)?.[1];
  return extension ? copy.findExtension.replace('{extension}', extension) : copy.browseFiles;
}
