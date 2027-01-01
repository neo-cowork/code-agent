import { redactCredentialText } from '@shared/security/secretPatterns';
import { humanizeToolPath, type ToolPathDisplay } from '@shared/utils/humanizeToolPath';
import type { Language } from '../../i18n';
import { imageReadApproval } from '../../i18n/imageReadApproval';
import { formatFilePath, type ApprovalPathContext } from './utils';

interface ImageBatchEntry {
  path: string;
  /** Host classification of this exact entry (upload / temp root), when there is one. */
  display?: ToolPathDisplay;
}

/** A host classification counts only when it is well-formed and names this exact entry. */
function matchingPathDisplay(raw: unknown, entry: string): ToolPathDisplay | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { path, kind, rest } = raw as Record<string, unknown>;
  if (path !== entry || (kind !== 'upload' && kind !== 'temp') || typeof rest !== 'string') return undefined;
  return { path, kind, rest };
}

/**
 * String entries from a batch image_analyze request, each paired with the host
 * classification at the same index. Prefers the normalized list.
 */
export function imageReadBatchEntries(details: {
  imagePaths?: readonly string[];
  imagePathDisplays?: readonly unknown[];
  paths?: unknown;
  pathDisplays?: unknown;
}): ImageBatchEntry[] {
  const normalized = Array.isArray(details.imagePaths) && details.imagePaths.length > 0;
  const entries: readonly unknown[] = normalized
    ? details.imagePaths ?? []
    : Array.isArray(details.paths) ? details.paths : [];
  const rawDisplays = normalized ? details.imagePathDisplays : details.pathDisplays;
  const displays: readonly unknown[] = Array.isArray(rawDisplays) ? rawDisplays : [];
  return entries.flatMap((entry, index) => (typeof entry === 'string'
    ? [{ path: entry, display: matchingPathDisplay(displays[index], entry) }]
    : []));
}

export function hasImageReadSubject(details: {
  filePath?: string;
  path?: string;
  imagePaths?: readonly string[];
  paths?: unknown;
}): boolean {
  const file = details.filePath || details.path;
  if (typeof file === 'string' && file.trim()) return true;
  return imageReadBatchEntries(details).length > 0;
}

/**
 * Single-path display pipeline for DetailItem and batch picture rows: match the host place word on the original
 * entry, then mask credentials; with no host match, mask and apply humanizeToolPath shortening (when requested)
 * or workspace/home folding.
 */
export function presentApprovalPath(
  rawPath: string,
  language: Language,
  pathDisplay?: ToolPathDisplay,
  pathContext?: ApprovalPathContext,
  options?: { shorten?: boolean },
): string {
  const placed = humanizeToolPath(rawPath, language, pathDisplay);
  if (placed !== rawPath) return redactCredentialText(placed);
  const redacted = redactCredentialText(rawPath);
  if (options?.shorten) {
    return humanizeToolPath(redacted, language, undefined, {
      shorten: true,
      workspaceRoot: pathContext?.workspaceRoot,
      homeDir: pathContext?.homeDir,
    });
  }
  return formatFilePath(redacted, pathContext);
}

/**
 * One line per path, each through the shared single-path pipeline with default shortening.
 * DetailItem only looks at how the joined value starts, so this runs first.
 */
export function presentImageBatchPaths(
  entries: readonly ImageBatchEntry[],
  language: Language,
  pathContext?: ApprovalPathContext,
): string {
  return entries
    .map(({ path, display }) => presentApprovalPath(path, language, display, pathContext, { shorten: true }))
    .join('\n');
}

/** Full credential-redacted lines for click-to-expand verification on batch image approvals. */
export function presentImageBatchFullPaths(entries: readonly ImageBatchEntry[]): string {
  return entries.map(({ path }) => redactCredentialText(path)).join('\n');
}

/** The batch question names only the count, never a path. */
export function describeImageReadApproval(
  path: string | undefined,
  language: Language,
  batchCount = 0,
) {
  const copy = imageReadApproval[language];
  const name = redactCredentialText(path?.split(/[\\/]/u).pop()?.trim() ?? '');
  return {
    title: copy.title,
    question: !name && batchCount > 0 ? copy.questionBatch(batchCount) : copy.question(name),
    consequence: copy.consequence,
  };
}
