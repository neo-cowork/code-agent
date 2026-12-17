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
 * Single-path display pipeline shared by DetailItem, batch picture rows and
 * image_read user-request quotes: match the host place word on the original
 * entry, then mask credentials; with no host match, mask and fold workspace/home.
 */
export function presentApprovalPath(
  rawPath: string,
  language: Language,
  pathDisplay?: ToolPathDisplay,
  pathContext?: ApprovalPathContext,
): string {
  const placed = humanizeToolPath(rawPath, language, pathDisplay);
  return placed === rawPath
    ? formatFilePath(redactCredentialText(rawPath), pathContext)
    : redactCredentialText(placed);
}

/**
 * One line per path, each through the shared single-path pipeline.
 * DetailItem only looks at how the joined value starts, so this runs first.
 */
export function presentImageBatchPaths(
  entries: readonly ImageBatchEntry[],
  language: Language,
  pathContext?: ApprovalPathContext,
): string {
  return entries.map(({ path, display }) => presentApprovalPath(path, language, display, pathContext)).join('\n');
}

/**
 * Raw-to-display pairs for rewriting image target paths inside UserRequestQuote
 * on an image_read card, using the same pipeline as the picture detail row.
 */
export function imageReadQuotePathDisplays(
  details: {
    filePath?: string;
    path?: string;
    pathDisplay?: ToolPathDisplay;
    imagePaths?: readonly string[];
    imagePathDisplays?: readonly unknown[];
    paths?: unknown;
    pathDisplays?: unknown;
  },
  language: Language,
  pathContext?: ApprovalPathContext,
): Array<{ raw: string; display: string }> {
  const filePath = details.filePath || details.path;
  const entries: ImageBatchEntry[] = filePath
    ? [{ path: filePath, display: details.pathDisplay }]
    : imageReadBatchEntries(details);
  const seen = new Set<string>();
  const pairs: Array<{ raw: string; display: string }> = [];
  for (const { path, display } of entries) {
    const rendered = presentApprovalPath(path, language, display, pathContext);
    const candidates = [
      path,
      redactCredentialText(path),
      redactCredentialText(path, { redacted: '***REDACTED***' }),
    ];
    for (const raw of candidates) {
      if (!raw || raw === rendered || seen.has(raw)) continue;
      seen.add(raw);
      pairs.push({ raw, display: rendered });
    }
  }
  return pairs;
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
