import { redactCredentialText } from '@shared/security/secretPatterns';
import { humanizeToolPath } from '@shared/utils/humanizeToolPath';
import type { Language } from '../../i18n';
import { imageReadApproval } from '../../i18n/imageReadApproval';
import { formatFilePath, type ApprovalPathContext } from './utils';

/** String entries from a batch image_analyze request. Prefers the normalized list. */
export function imageReadBatchPaths(details: {
  imagePaths?: readonly string[];
  paths?: unknown;
}): string[] {
  if (Array.isArray(details.imagePaths) && details.imagePaths.length > 0) {
    return details.imagePaths.filter((entry) => typeof entry === 'string');
  }
  if (!Array.isArray(details.paths)) return [];
  return details.paths.filter((entry): entry is string => typeof entry === 'string');
}

export function hasImageReadSubject(details: {
  filePath?: string;
  path?: string;
  imagePaths?: readonly string[];
  paths?: unknown;
}): boolean {
  const file = details.filePath || details.path;
  if (typeof file === 'string' && file.trim()) return true;
  return imageReadBatchPaths(details).length > 0;
}

/**
 * One line per path. DetailItem applies isPath to the joined value and only
 * looks at how that whole string starts, so each path is formatted here first.
 */
export function presentImageBatchPaths(
  paths: readonly string[],
  language: Language,
  pathContext?: ApprovalPathContext,
): string {
  return paths.map((entry) => {
    const redacted = redactCredentialText(entry);
    const human = humanizeToolPath(redacted, language);
    return human === redacted ? formatFilePath(redacted, pathContext) : human;
  }).join('\n');
}

export function describeImageReadApproval(
  path: string | undefined,
  language: Language,
  imagePaths?: readonly string[],
) {
  const copy = imageReadApproval[language];
  const name = redactCredentialText(path?.split(/[\\/]/u).pop()?.trim() ?? '');
  const batch = !name && imagePaths && imagePaths.length > 0
    ? imagePaths.map((entry) => redactCredentialText(entry))
    : undefined;
  return {
    title: copy.title,
    question: batch ? copy.questionBatch(batch.length) : copy.question(name),
    consequence: copy.consequence,
  };
}
