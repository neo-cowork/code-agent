// ============================================================================
// Artifact Render Review Boundary & Repair-Round Stamp Merge Helpers
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';
import type {
  ArtifactRenderReviewFileResult,
  ArtifactRenderReviewStamp,
} from './artifactState';

export type ArtifactRenderIssue = ArtifactRenderReviewStamp['issues'][number];
export type ArtifactRenderReviewStatus = ArtifactRenderReviewStamp['status'];

export type WorkspaceBoundaryCheck =
  | { status: 'ok'; canonicalPath: string }
  | { status: 'missing' }
  | { status: 'not_file' }
  | { status: 'outside_boundary'; reason: string };

export function uniquePaths(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

export function needsRevision(issues: readonly ArtifactRenderIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'high' || issue.severity === 'medium');
}

function isStrictlyWithinRoot(canonicalTarget: string, canonicalRoot: string): boolean {
  const rel = path.relative(canonicalRoot, canonicalTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function canonicalizeExistingDir(dirPath: string | undefined): string | null {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return null;
  try {
    const resolved = fs.realpathSync(dirPath);
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function errorCodeOf(err: unknown): string {
  return err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
}

function checkMissingOrSymlinkEscape(
  filePath: string,
  canonicalWorkRoot: string,
  outsideReason: string,
): WorkspaceBoundaryCheck {
  try {
    const canonicalCandidate = canonicalizeWorkspacePath(filePath);
    return isStrictlyWithinRoot(canonicalCandidate, canonicalWorkRoot)
      ? { status: 'missing' }
      : { status: 'outside_boundary', reason: outsideReason };
  } catch {
    return { status: 'outside_boundary', reason: outsideReason };
  }
}

export function inspectWorkspaceFileBoundary(
  filePath: string,
  canonicalWorkRoot: string | null,
): WorkspaceBoundaryCheck {
  if (!canonicalWorkRoot) return { status: 'outside_boundary', reason: 'invalid_working_directory' };
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(filePath);
  } catch (err: unknown) {
    const code = errorCodeOf(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return checkMissingOrSymlinkEscape(filePath, canonicalWorkRoot, 'outside_working_directory');
    }
    return { status: 'outside_boundary', reason: 'lstat_failed' };
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = fs.realpathSync(filePath);
  } catch (err: unknown) {
    if (lstat.isSymbolicLink()) return checkMissingOrSymlinkEscape(filePath, canonicalWorkRoot, 'symlink_escape');
    const code = errorCodeOf(err);
    return (code === 'ENOENT' || code === 'ENOTDIR')
      ? { status: 'missing' }
      : { status: 'outside_boundary', reason: 'realpath_failed' };
  }

  if (!isStrictlyWithinRoot(canonicalTarget, canonicalWorkRoot)) {
    return { status: 'outside_boundary', reason: lstat.isSymbolicLink() ? 'symlink_escape' : 'outside_working_directory' };
  }
  try {
    return fs.statSync(canonicalTarget).isFile() ? { status: 'ok', canonicalPath: canonicalTarget } : { status: 'not_file' };
  } catch {
    return { status: 'missing' };
  }
}

export function authorizeVlmImagePath(
  imagePath: string,
  canonicalWorkRoot: string | null,
  allowedTempDirCanonical: string | null,
): string | null {
  let canonicalImage: string;
  try {
    canonicalImage = fs.realpathSync(imagePath);
    if (!fs.statSync(canonicalImage).isFile()) return null;
  } catch {
    return null;
  }
  if (allowedTempDirCanonical && isStrictlyWithinRoot(canonicalImage, allowedTempDirCanonical)) {
    return canonicalImage;
  }
  if (canonicalWorkRoot && isStrictlyWithinRoot(canonicalImage, canonicalWorkRoot)) {
    return canonicalImage;
  }
  return null;
}

export function stampOf(
  status: ArtifactRenderReviewStatus,
  issues: ArtifactRenderIssue[],
  filesReviewed: string[],
  vlmCallsUsed: number,
  fileResults?: ArtifactRenderReviewFileResult[],
): ArtifactRenderReviewStamp {
  const skippedFiles = fileResults
    ? fileResults.filter((entry) => entry.status === 'skipped').map((entry) => entry.file)
    : undefined;
  return {
    status,
    issues,
    filesReviewed,
    vlmCallsUsed,
    ...(fileResults ? { fileResults } : {}),
    ...(skippedFiles ? { skippedFiles } : {}),
  };
}

export function resolveAggregateSkipStatus(
  skippedEntries: readonly ArtifactRenderReviewFileResult[],
): ArtifactRenderReviewStatus {
  if (skippedEntries.some((entry) => entry.reason === 'skipped_boundary')) return 'skipped_boundary';
  if (skippedEntries.some((entry) => entry.reason === 'skipped_render_failed')) return 'skipped_render_failed';
  if (skippedEntries.some((entry) => entry.reason === 'skipped_no_libreoffice')) return 'skipped_no_libreoffice';
  return 'skipped_no_vlm';
}

/**
 * R2-I2：补轮只复检上一轮产生 issue 的文件时，把最新结果与 previousStamp 中其余必检文件
 * （尤其是 skipped / passed）按路径合并，再以完整集合重新聚合整单 status、skippedFiles 与
 * filesReviewed，杜绝「修复 HTML 后丢弃先前 skipped 图片/视频而误判 passed」。
 */
export function mergeRepairRoundStamp(
  previousStamp: ArtifactRenderReviewStamp,
  currentStamp: ArtifactRenderReviewStamp,
  recheckedFiles: readonly string[],
): ArtifactRenderReviewStamp {
  const recheckedSet = new Set(recheckedFiles);
  const mergedResults = new Map<string, ArtifactRenderReviewFileResult>();

  if (previousStamp.fileResults && previousStamp.fileResults.length > 0) {
    for (const entry of previousStamp.fileResults) {
      mergedResults.set(entry.file, entry);
    }
  } else {
    const previousIssueFiles = new Set(previousStamp.issues.map((issue) => issue.file));
    for (const filePath of previousStamp.filesReviewed) {
      if (!previousIssueFiles.has(filePath)) {
        mergedResults.set(filePath, { file: filePath, status: 'passed' });
      }
    }
  }

  for (const entry of currentStamp.fileResults ?? []) {
    mergedResults.set(entry.file, entry);
  }

  const orderedFiles = uniquePaths([
    ...(previousStamp.fileResults?.map((entry) => entry.file) ?? previousStamp.filesReviewed),
    ...(currentStamp.fileResults?.map((entry) => entry.file) ?? currentStamp.filesReviewed),
  ]);
  const mergedFileResults = orderedFiles
    .map((filePath) => mergedResults.get(filePath))
    .filter((entry): entry is ArtifactRenderReviewFileResult => entry !== undefined);

  const retainedIssues = previousStamp.issues.filter((issue) => !recheckedSet.has(issue.file));
  const mergedIssues = [...retainedIssues, ...currentStamp.issues];
  const mergedFilesReviewed = uniquePaths([
    ...previousStamp.filesReviewed,
    ...currentStamp.filesReviewed,
  ]);
  const vlmCallsUsed = currentStamp.vlmCallsUsed ?? previousStamp.vlmCallsUsed ?? 0;

  if (mergedFileResults.length === 0) {
    return stampOf(currentStamp.status, mergedIssues, mergedFilesReviewed, vlmCallsUsed);
  }
  if (needsRevision(mergedIssues) || mergedFileResults.some((entry) => entry.status === 'failed')) {
    return stampOf('failed', mergedIssues, mergedFilesReviewed, vlmCallsUsed, mergedFileResults);
  }
  const skippedEntries = mergedFileResults.filter((entry) => entry.status === 'skipped');
  if (skippedEntries.length > 0) {
    const aggregateStatus = resolveAggregateSkipStatus(skippedEntries);
    return stampOf(aggregateStatus, mergedIssues, mergedFilesReviewed, vlmCallsUsed, mergedFileResults);
  }
  return stampOf('passed', mergedIssues, mergedFilesReviewed, vlmCallsUsed, mergedFileResults);
}
