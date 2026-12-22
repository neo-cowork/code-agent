import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Message } from '../../../shared/contract';
import { makeEvidenceRef, type EvidenceRef } from '../../../shared/contract/evidence';

const MAX_EVIDENCE_READBACK_BYTES = 10 * 1024 * 1024;
const TEXT_DOCUMENT_EXTENSIONS = new Set(['.md', '.txt', '.html', '.csv']);
const EXPLICIT_DIRECT_WRITE_TOOLS = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'append', 'append_file', 'multiedit',
  'notebookedit', 'notebook_edit',
]);

export function collectExplicitDirectWritePaths(
  messages: readonly Message[] | undefined,
  normalizePath: (raw: string) => string,
): Set<string> {
  const paths = new Set<string>();
  if (!messages) return paths;
  const lastUserIdx = messages.findLastIndex((message) => message.role === 'user');
  const active = messages.slice(Math.max(0, lastUserIdx));
  const writeCallIds = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) paths.add(normalizePath(value));
  };
  for (const message of active) {
    for (const call of message.toolCalls ?? []) {
      if (EXPLICIT_DIRECT_WRITE_TOOLS.has(call.name.toLowerCase())) writeCallIds.add(call.id);
    }
  }
  for (const message of active) {
    for (const result of message.toolResults ?? []) {
      if (!result.success || !writeCallIds.has(result.toolCallId)) continue;
      if (Array.isArray(result.metadata?.changedFiles)) result.metadata.changedFiles.forEach(add);
      add(result.outputPath);
      add(result.metadata?.outputPath);
      add(result.metadata?.filePath);
    }
  }
  return paths;
}

export function isCanonicalPathWithinWorkspace(canonicalTarget: string, canonicalRoot: string): boolean {
  const rel = relative(canonicalRoot, canonicalTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function resolveCanonicalWorkspaceRoot(cwd: string): string | null {
  if (!cwd?.trim()) return null;
  try {
    const canonicalRoot = realpathSync(resolve(cwd));
    return statSync(canonicalRoot).isDirectory() ? canonicalRoot : null;
  } catch {
    return null;
  }
}

export type FileEvidenceBoundaryCheck =
  | { status: 'ok'; canonicalPath: string; isSymlink: boolean; size: number }
  | { status: 'outside_workspace'; canonicalPath: string; isSymlink: boolean; size: number };

/**
 * Canonical path & workspace boundary check executed BEFORE any file content read.
 * Uses only metadata syscalls (`lstatSync` / `realpathSync` / `statSync`), reading 0 bytes.
 */
export function inspectFileEvidenceBoundary(filePath: string, cwd: string): FileEvidenceBoundaryCheck {
  const targetPath = resolve(cwd, filePath);
  const lstat = lstatSync(targetPath);
  const canonical = realpathSync(targetPath);
  const stat = statSync(canonical);
  if (!stat.isFile()) throw new Error('FILE_EVIDENCE_NOT_A_FILE');
  const canonicalRoot = resolveCanonicalWorkspaceRoot(cwd);
  if (!canonicalRoot || !isCanonicalPathWithinWorkspace(canonical, canonicalRoot)) {
    return {
      status: 'outside_workspace',
      canonicalPath: canonical,
      isSymlink: lstat.isSymbolicLink(),
      size: stat.size,
    };
  }
  return {
    status: 'ok',
    canonicalPath: canonical,
    isSymlink: lstat.isSymbolicLink(),
    size: stat.size,
  };
}

/**
 * Shared locator for completion and goal gates. Never repair a missing locator by guessing.
 *
 * 「读不回内容」和「文件不存在」是两件事，不许合并成一条打回理由：一个 30MB 的 mp4/pptx
 * 交付物确实在盘上，只是超过了摘要读取上限。基线（statSync().isFile()）对它是放行的，
 * 把它和「不存在」并成一条会让 attempt_completion 被反复打回到预算耗尽，而提示词还说
 * 「产物不可读」。所以：只有 realpath/stat 真的失败（路径不存在、不可达）才抛错；
 * 存在但过大或非普通文件时照样出具存在性证据，只是不带内容摘要、也不做正文断言检查。
 * 工作区外路径（绝对越界、`..` 穿越、符号链接逃逸）在第一次内容读取前直接拦截：
 * 0 字节读取、不计算 SHA-256、返回 state='not_run' 与 boundaryBlocked=true。
 */
export function readbackFileEvidence(filePath: string, cwd: string, source: string): {
  evidence: EvidenceRef;
  documentText?: string;
  boundaryBlocked?: boolean;
} {
  const boundary = inspectFileEvidenceBoundary(filePath, cwd);
  const canonical = boundary.canonicalPath;
  if (boundary.status === 'outside_workspace') {
    return {
      evidence: makeEvidenceRef({ kind: 'file', ref: canonical, source, state: 'not_run' }),
      boundaryBlocked: true,
    };
  }
  if (boundary.size > MAX_EVIDENCE_READBACK_BYTES) {
    // 存在性成立、内容未读：digest 留空，state 记 'candidate' 而不是 'read'，
    // 别让下游把「没读过」当成「读过且核对无误」。
    return {
      evidence: makeEvidenceRef({ kind: 'file', ref: canonical, source, state: 'candidate' }),
    };
  }
  const bytes = readFileSync(canonical);
  return {
    evidence: makeEvidenceRef({ kind: 'file', ref: canonical, source,
      digest: createHash('sha256').update(bytes).digest('hex'), state: 'read' }),
    ...(TEXT_DOCUMENT_EXTENSIONS.has(extname(canonical).toLowerCase()) ? { documentText: bytes.toString('utf8') } : {}),
  };
}
