// ============================================================================
// Compaction Gap Audit — Deterministic Post-Summary Identifier & Constraint Check
// ============================================================================
// Inspired by Alma's electron/compaction-gaps.ts (PM-357), without an extra LLM
// call: checks whether critical identifiers (file paths, error codes, technical
// handles) and explicit user constraints/negations from compacted messages were
// dropped or abbreviated in the generated summary.
// ============================================================================

import type { CompactionSurvivorManifest, Message } from '../../shared/contract';
import type { ContextSurvivorManifest } from './survivorManifest';

export type CompactionGapKind = 'file_path' | 'error_code' | 'identifier' | 'constraint';

export interface CompactionGapItem {
  kind: CompactionGapKind;
  value: string;
  line: string;
  sourceRole?: string;
  sourceMessageId?: string;
  /** True when the summary mentions only a shortened form (e.g. basename or ~/path). */
  abbreviated?: boolean;
  severity: 'critical' | 'warning';
}

export interface CompactionGapAuditResult {
  ok: boolean;
  gaps: CompactionGapItem[];
  missingPaths: string[];
  missingErrorCodes: string[];
  missingIdentifiers: string[];
  missingConstraints: string[];
  repairPromptAddendum: string;
}

export interface CompactionGapAuditInput {
  summary: string;
  messages: ReadonlyArray<Partial<Message>>;
  manifest?: Partial<CompactionSurvivorManifest> | Partial<ContextSurvivorManifest>;
  previousSummary?: string | null;
  maxConstraints?: number;
}

const DEFAULT_MAX_CONSTRAINTS = 40;
const MIN_CONSTRAINT_LEN = 4;
const MAX_CONSTRAINT_LEN = 220;
const MAX_LINE_LEN = 160;

// Absolute POSIX/Windows paths and common repo-relative source/config paths.
const ABS_PATH_RE = /(?:^|[\s"'`([{<=])((?:\/(?:Users|home|var|tmp|opt|etc|app|src|tests|usr|srv|workspace)[^\s"'`<>|:*?()[\]{};,]*)|(?:[A-Za-z]:\\[^\s"'`<>|:*?()[\]{};,]+))/g;
const REL_PATH_RE = /(?:^|[\s"'`([{<=])((?:src|tests|scripts|packages|docs|electron|server-go|android-native|ios-native)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})(?=$|[\s"'`)\]}.,;:!?])/g;

// Structured error codes (known POSIX/Node errnos, DNS EAI_*, SQLite, ERR_*, TS*, HTTP 4xx-5xx, EXIT_CODE).
const POSIX_ERRNO_CODES =
  'ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ENOTEMPTY|EINVAL|EBUSY|EMFILE|ENFILE|ENOSPC|EROFS|EPIPE|EAGAIN|EWOULDBLOCK|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EADDRINUSE|EADDRNOTAVAIL|ESPIPE|EXDEV|ENAMETOOLONG|EFBIG|ESRCH|ECHILD|EINTR|EIO|ENXIO|E2BIG|ENOEXEC|EBADF|ENOMEM|EFAULT|ENODEV|ENOTTY|ETXTBSY|ERANGE|EDEADLK|ENOLCK|ENOSYS|ELOOP|EPROTO|EOVERFLOW|ESOCKTNOSUPPORT|EPROTONOSUPPORT|EAFNOSUPPORT|ENOBUFS|EISCONN|ENOTCONN|ESHUTDOWN|EHOSTDOWN|ECANCELED|ECANCELLED';
const ERROR_CODE_RE = new RegExp(
  `\\b(?:${POSIX_ERRNO_CODES}|EAI_[A-Z0-9_]+|SQLITE_[A-Z_]+|ERR_[A-Z0-9_]+|TS\\d{4}|HTTP\\s?[45]\\d{2}|EXIT_CODE=\\d+)\\b`,
  'g',
);

// High-signal handles: git branch/worktree names or localhost/explicit port specs.
const BRANCH_HANDLE_RE = /(?:^|[\s"'`([{])((?:feat|fix|chore|refactor|hotfix|release)\/[A-Za-z0-9._-]+)(?=$|[\s"'`)\]}.,;:!?])/g;
const PORT_HANDLE_RE = /\b(?:localhost|127\.0\.0\.1):(\d{2,5})\b/g;

// Standing user constraints & negations (EN + CJK). Regex literals are exempt from CJK copy ratchets.
const CONSTRAINT_RE =
  /\b(?:always|never|must(?:\s+not)?|do not|don't|cannot|can't|only|from now on|make sure|ensure|avoid|forbid(?:den)?|strictly|no\s+(?:force[- ]?push|push(?:ing)?|mock(?:s|ing)?|edits?))\b|必须|务必|一定|不要|不能|不许|不准|禁止|严禁|永远|始终|每次|一律|以后|只能|别|切勿|避免|确保|只改|不改|不推|不删/i;
const NEGATION_RE =
  /\b(?:never|not|don't|do not|cannot|can't|forbid(?:den)?|avoid|no)\b|不要|不能|不许|不准|禁止|严禁|别|切勿|避免|不改|不推|不删/i;
const QUESTION_RE = /[?？]\s*$/;
const TOOL_LINE_RE = /^(?:call:|result:|error:|\[Tool:|\[tool (?:calls|results|output))/i;
const UNIT_RE = /[a-z0-9][a-z0-9._/-]+|\p{Script=Han}/gu;

function clampLine(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  const chars = Array.from(trimmed);
  return chars.length > MAX_LINE_LEN ? `${chars.slice(0, MAX_LINE_LEN - 1).join('')}...` : trimmed;
}

function stripTrailingPunct(value: string): string {
  return value.replace(/[.,;:!?)\]}]+$/g, '');
}

function isAbbreviatedPath(filePath: string, summary: string): boolean {
  const homeMatch = /^\/(?:Users|home)\/[^/]+(\/.+)$/.exec(filePath);
  if (homeMatch && summary.includes(`~${homeMatch[1]}`)) {
    return true;
  }
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/');
  if (parts.length < 2) return false;
  const tail = parts[parts.length - 1];
  return Array.from(tail).length >= 5 && /[0-9._-]/.test(tail) && summary.includes(tail);
}

function contentUnits(text: string): Set<string> {
  const units = new Set<string>();
  for (const match of text.toLowerCase().matchAll(UNIT_RE)) {
    units.add(match[0]);
  }
  return units;
}

function summaryCoversConstraint(line: string, summaryLines: readonly string[], summaryLower: string): boolean {
  const needle = line.trim().toLowerCase();
  if (!needle) return true;
  if (summaryLower.includes(needle)) return true;

  const want = contentUnits(line);
  if (want.size === 0) return true;
  const requiresNegation = NEGATION_RE.test(line);

  for (const candidate of summaryLines) {
    if (requiresNegation && !NEGATION_RE.test(candidate)) continue;
    const have = contentUnits(candidate);
    let hit = 0;
    for (const unit of want) {
      if (have.has(unit)) hit += 1;
    }
    if (hit * 5 >= want.size * 3) return true;
  }
  return false;
}

function messageText(message: Partial<Message>): string {
  const chunks: string[] = [];
  if (typeof message.content === 'string' && message.content) {
    chunks.push(message.content);
  }
  if (Array.isArray(message.toolResults)) {
    for (const result of message.toolResults) {
      if (typeof result.error === 'string' && result.error) chunks.push(result.error);
      if (typeof result.outputPath === 'string' && result.outputPath) chunks.push(result.outputPath);
    }
  }
  return chunks.join('\n');
}

function collectFromText(
  text: string,
  meta: { role?: string; id?: string },
  seenPaths: Set<string>,
  seenErrors: Set<string>,
  seenIds: Set<string>,
  summary: string,
  summaryLower: string,
  gaps: CompactionGapItem[],
): void {
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const clamped = clampLine(line);

    for (const match of line.matchAll(ABS_PATH_RE)) {
      const value = stripTrailingPunct(match[1] ?? '');
      if (!value || value.length < 3 || seenPaths.has(value)) continue;
      seenPaths.add(value);
      if (!summary.includes(value)) {
        gaps.push({
          kind: 'file_path',
          value,
          line: clamped,
          sourceRole: meta.role,
          sourceMessageId: meta.id,
          ...(isAbbreviatedPath(value, summary) ? { abbreviated: true } : {}),
          severity: 'critical',
        });
      }
    }

    for (const match of line.matchAll(REL_PATH_RE)) {
      const value = stripTrailingPunct(match[1] ?? '');
      if (!value || seenPaths.has(value)) continue;
      seenPaths.add(value);
      if (!summary.includes(value)) {
        gaps.push({
          kind: 'file_path',
          value,
          line: clamped,
          sourceRole: meta.role,
          sourceMessageId: meta.id,
          ...(isAbbreviatedPath(value, summary) ? { abbreviated: true } : {}),
          severity: 'critical',
        });
      }
    }

    for (const match of line.matchAll(ERROR_CODE_RE)) {
      const value = (match[0] ?? '').trim();
      if (!value || seenErrors.has(value)) continue;
      seenErrors.add(value);
      if (!summaryLower.includes(value.toLowerCase())) {
        gaps.push({
          kind: 'error_code',
          value,
          line: clamped,
          sourceRole: meta.role,
          sourceMessageId: meta.id,
          severity: 'critical',
        });
      }
    }

    for (const match of line.matchAll(BRANCH_HANDLE_RE)) {
      const value = stripTrailingPunct(match[1] ?? '');
      if (!value || seenIds.has(value)) continue;
      seenIds.add(value);
      if (!summary.includes(value)) {
        gaps.push({
          kind: 'identifier',
          value,
          line: clamped,
          sourceRole: meta.role,
          sourceMessageId: meta.id,
          severity: 'warning',
        });
      }
    }

    for (const match of line.matchAll(PORT_HANDLE_RE)) {
      const value = match[0];
      if (!value || seenIds.has(value)) continue;
      seenIds.add(value);
      if (!summaryLower.includes(value.toLowerCase())) {
        gaps.push({
          kind: 'identifier',
          value,
          line: clamped,
          sourceRole: meta.role,
          sourceMessageId: meta.id,
          severity: 'warning',
        });
      }
    }
  }
}

export function buildCompactionGapRepairAddendum(
  audit: Pick<CompactionGapAuditResult, 'missingPaths' | 'missingErrorCodes' | 'missingIdentifiers' | 'missingConstraints'>,
): string {
  const sections: string[] = [];
  if (audit.missingPaths.length > 0) {
    sections.push([
      'Dropped file paths (include verbatim):',
      ...audit.missingPaths.map((item) => `- \`${item}\``),
    ].join('\n'));
  }
  if (audit.missingErrorCodes.length > 0) {
    sections.push([
      'Dropped error codes (include verbatim):',
      ...audit.missingErrorCodes.map((item) => `- \`${item}\``),
    ].join('\n'));
  }
  if (audit.missingIdentifiers.length > 0) {
    sections.push([
      'Dropped branch/port identifiers (include verbatim):',
      ...audit.missingIdentifiers.map((item) => `- \`${item}\``),
    ].join('\n'));
  }
  if (audit.missingConstraints.length > 0) {
    sections.push([
      'Dropped user constraints / negations (preserve accurately):',
      ...audit.missingConstraints.map((item) => `- "${item}"`),
    ].join('\n'));
  }
  if (sections.length === 0) return '';
  return `Compaction gap audit detected dropped details from compacted turns:\n\n${sections.join('\n\n')}`;
}

/**
 * Audits a compaction summary against the compacted messages, optional previous
 * summary, and optional survivor manifest to detect dropped paths, error codes,
 * key handles, and explicit user constraints/negations.
 */
export function auditCompactionGaps(input: CompactionGapAuditInput): CompactionGapAuditResult {
  const summary = input.summary ?? '';
  const summaryLower = summary.toLowerCase();
  const summaryLines = summary.split('\n').map((line) => line.trim()).filter(Boolean);
  const maxConstraints = Math.max(0, input.maxConstraints ?? DEFAULT_MAX_CONSTRAINTS);

  const seenPaths = new Set<string>();
  const seenErrors = new Set<string>();
  const seenIds = new Set<string>();
  const seenConstraints = new Set<string>();
  const gaps: CompactionGapItem[] = [];

  // 1. Check manifest file paths (required paths, or all paths when none are marked required).
  const manifestFiles = Array.isArray(input.manifest?.files) ? input.manifest.files : [];
  const hasRequiredMarks = manifestFiles.some(
    (file) => typeof (file as { required?: unknown })?.required === 'boolean',
  );
  for (const file of manifestFiles) {
    const filePath = typeof file?.path === 'string' ? file.path.trim() : '';
    const isRequired = (file as { required?: boolean })?.required === true;
    if (!filePath || (hasRequiredMarks && !isRequired) || seenPaths.has(filePath)) continue;
    seenPaths.add(filePath);
    if (!summary.includes(filePath)) {
      gaps.push({
        kind: 'file_path',
        value: filePath,
        line: filePath,
        ...(isAbbreviatedPath(filePath, summary) ? { abbreviated: true } : {}),
        severity: 'critical',
      });
    }
  }

  // 2. Scan previous summary (if merging) for identifiers/paths/errors.
  if (input.previousSummary) {
    collectFromText(
      input.previousSummary,
      { role: 'system', id: 'previous-summary' },
      seenPaths,
      seenErrors,
      seenIds,
      summary,
      summaryLower,
      gaps,
    );
  }

  // 3. Scan compacted messages for paths, error codes, identifiers, and user constraints.
  const constraintCandidates: CompactionGapItem[] = [];
  for (const message of input.messages) {
    const text = messageText(message);
    if (!text) continue;
    collectFromText(
      text,
      { role: message.role, id: message.id },
      seenPaths,
      seenErrors,
      seenIds,
      summary,
      summaryLower,
      gaps,
    );

    if (message.role !== 'user') continue;
    let inReminder = false;
    for (const rawLine of text.split('\n')) {
      if (rawLine.includes('<system-reminder>')) inReminder = true;
      if (inReminder) {
        if (rawLine.includes('</system-reminder>')) inReminder = false;
        continue;
      }
      const line = rawLine.trim().replace(/^[-*>]\s+/, '');
      const len = Array.from(line).length;
      if (
        len < MIN_CONSTRAINT_LEN
        || len > MAX_CONSTRAINT_LEN
        || /^[[<]/.test(line)
        || TOOL_LINE_RE.test(line)
        || QUESTION_RE.test(line)
        || !CONSTRAINT_RE.test(line)
        || seenConstraints.has(line)
      ) {
        continue;
      }
      seenConstraints.add(line);
      if (!summaryCoversConstraint(line, summaryLines, summaryLower)) {
        constraintCandidates.push({
          kind: 'constraint',
          value: line,
          line: clampLine(line),
          sourceRole: message.role,
          sourceMessageId: message.id,
          severity: 'warning',
        });
      }
    }
  }

  const keptConstraints = maxConstraints > 0
    ? constraintCandidates.slice(Math.max(0, constraintCandidates.length - maxConstraints))
    : [];
  gaps.push(...keptConstraints);

  const missingPaths = gaps.filter((g) => g.kind === 'file_path').map((g) => g.value);
  const missingErrorCodes = gaps.filter((g) => g.kind === 'error_code').map((g) => g.value);
  const missingIdentifiers = gaps.filter((g) => g.kind === 'identifier').map((g) => g.value);
  const missingConstraints = gaps.filter((g) => g.kind === 'constraint').map((g) => g.value);

  const result: CompactionGapAuditResult = {
    ok: gaps.length === 0,
    gaps,
    missingPaths,
    missingErrorCodes,
    missingIdentifiers,
    missingConstraints,
    repairPromptAddendum: '',
  };
  result.repairPromptAddendum = buildCompactionGapRepairAddendum(result);
  return result;
}
