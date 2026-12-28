// ============================================================================
// Tool Result Spill — 大工具结果落盘 (GAP-009)
// ============================================================================
// 所有截断点（bash 30K chars / MCP 50K chars / window-derived L1 budget）在截断前
// 调用 spillToolResult，把完整输出写入 session 临时目录，截断文本尾部附加路径提示，
// 模型可用 Read/Grep 零成本回查完整输出，不必重跑命令。
//
// 设计原则：
// - best-effort：落盘失败绝不影响工具结果本身（返回 null，调用方跳过提示）
// - 防重复：已带落盘提示的内容跳过（L1 budget 不会对 bash 已落盘的结果二次落盘）
// - 不引入 logger 依赖，保持 import 图最小（toolResultBudget 等纯函数层也要用）
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { getUserConfigDir } from '../config/configPaths';
import { TOOL_RESULT_SPILL } from '../../shared/constants';

/** 落盘提示的标识前缀（同时用于防止重复落盘 + 压缩层豁免），常量定义见 TOOL_RESULT_SPILL */
export const SPILL_NOTICE_MARKER: string = TOOL_RESULT_SPILL.NOTICE_MARKER;

export interface SpillOptions {
  /** 完整输出内容 */
  content: string;
  /** 工具名（用于文件名） */
  toolName: string;
  /** 会话 ID（用于目录隔离），缺省落到 shared 目录 */
  sessionId?: string;
  /** 工具调用 ID（用于文件名唯一性），缺省用时间戳 */
  toolCallId?: string;
  /** 原始 transcript/message id；L1 projection 里用于回绑证据来源 */
  sourceMessageId?: string;
  /** 落盘原因，写入 archive ref，方便后续审计和 hydrate 策略判断 */
  reason?: string;
}

export interface ToolResultArchiveRef {
  version: 1;
  artifactId: string;
  filePath: string;
  toolName: string;
  sessionId: string;
  sha256: string;
  bytes: number;
  createdAt: number;
  reason: string;
  toolCallId?: string;
  sourceMessageId?: string;
  /** True when the archive enforces principal/session/workspace/permission/expiry binding. */
  strict?: boolean;
  /** Owning principal/subject identifier (e.g. 'main' or agentId). */
  principalId?: string;
  /** SHA-256 digest of the canonical workspace path (never stores/leaks raw host path). */
  workspaceDigest?: string;
  /** Host-assigned permission scope tag required to read this archive back. */
  permissionScope?: string;
  /** Tools whose reads produced this archive (revoking any of them revokes archive access). */
  sourceTools?: readonly string[];
  /** True when the archived payload originated from untrusted/tainted sources. */
  untrusted?: boolean;
  /** Expiration timestamp in ms since epoch. */
  expiresAt?: number;
}

export interface ToolResultSpillResult {
  filePath: string;
  archiveRef: ToolResultArchiveRef;
}

interface StrictSpillOptions {
  content: string;
  toolName: string;
  sessionId?: string;
  principalId?: string;
  workspace?: string;
  permissionScope?: string;
  sourceTools?: readonly string[];
  untrusted?: boolean;
  toolCallId?: string;
  sourceMessageId?: string;
  reason?: string;
  ttlMs?: number;
  now?: number;
}

export type StrictSpillFailureCode =
  | 'ARCHIVE_EMPTY_CONTENT'
  | 'ARCHIVE_TOO_LARGE'
  | 'ARCHIVE_SESSION_REQUIRED'
  | 'ARCHIVE_PRINCIPAL_REQUIRED'
  | 'ARCHIVE_WORKSPACE_REQUIRED'
  | 'ARCHIVE_WRITE_FAILED';

type StrictSpillResult =
  | { ok: true; filePath: string; archiveRef: ToolResultArchiveRef }
  | { ok: false; code: StrictSpillFailureCode };

interface ToolResultArchiveAccess {
  sessionId?: string;
  principalId?: string;
  workspace?: string;
  permissionScope?: string;
  deniedToolNames?: readonly string[];
  allowedToolNames?: readonly string[];
  revoked?: boolean;
  now?: number;
}

type ArchiveReadErrorCode =
  | 'ARCHIVE_NOT_FOUND'
  | 'ARCHIVE_SESSION_REQUIRED'
  | 'ARCHIVE_CROSS_SESSION'
  | 'ARCHIVE_CROSS_PRINCIPAL'
  | 'ARCHIVE_CROSS_WORKSPACE'
  | 'ARCHIVE_PERMISSION_REVOKED'
  | 'ARCHIVE_EXPIRED'
  | 'ARCHIVE_INVALID';

type ArchiveVerifiedReadResult =
  | { ok: true; content: string; archiveRef: ToolResultArchiveRef }
  | { ok: false; code: ArchiveReadErrorCode };

interface ToolResultSpillCleanupResult {
  deletedFiles: number;
  removedDir: boolean;
}

interface ToolResultSpillRetentionResult {
  deleted: number;
  deletedExpired: number;
  deletedOverQuota: number;
  failed: number;
}

/** 路径片段消毒：防止 sessionId / toolName 里的特殊字符构造出意外路径（含 .. 遍历 / 隐藏目录） */
function sanitizeSegment(segment: string): string {
  const clean = segment.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^\.+/, '_');
  if (clean.length <= TOOL_RESULT_SPILL.MAX_FILENAME_SEGMENT) return clean;
  return `${clean.slice(0, TOOL_RESULT_SPILL.MAX_FILENAME_SEGMENT - 13)}-${sha256(clean).slice(0, 12)}`;
}

function isValidStrictSessionId(sessionId: string | undefined): sessionId is string {
  if (typeof sessionId !== 'string') return false;
  const trimmed = sessionId.trim();
  if (!trimmed) return false;
  if (trimmed === TOOL_RESULT_SPILL.SHARED_SESSION || trimmed === 'protocol-unknown') return false;
  if (/^\.+$/.test(trimmed)) return false;
  return true;
}

/** Compute a deterministic digest for a workspace root without exposing raw host paths. */
function computeWorkspaceDigest(workspace: string): string {
  let canonical: string;
  try {
    canonical = fs.realpathSync(workspace);
  } catch {
    canonical = path.resolve(workspace);
  }
  return sha256(canonical);
}

/** Resolve the owning principal identifier from agent/guest context. */
export function resolveArchivePrincipal(input?: { agentId?: string; channelGuest?: unknown }): string {
  const raw = typeof input?.agentId === 'string' ? input.agentId.trim() : '';
  const base = !raw || raw === 'main' || raw === 'primary' ? 'primary' : raw;
  const guest = input?.channelGuest;
  if (!guest) return `owner:${base}`;
  const senderId = typeof guest === 'object' && guest !== null && 'senderId' in guest
    && typeof (guest as { senderId?: unknown }).senderId === 'string'
    ? (guest as { senderId: string }).senderId.trim()
    : '';
  return senderId ? `guest:${senderId}:${base}` : `guest:${base}`;
}

/** Resolve a deterministic permission scope tag for strict archive binding. */
export function resolveArchivePermissionScope(input?: { toolScope?: unknown; channelGuest?: unknown }): string {
  const mode = input?.channelGuest ? 'guest' : 'owner';
  const scopePart = input?.toolScope && typeof input.toolScope === 'object'
    ? sha256(JSON.stringify(input.toolScope)).slice(0, 12)
    : typeof input?.toolScope === 'string' && input.toolScope.trim()
      ? sanitizeSegment(input.toolScope.trim())
      : 'default';
  return `archive:${mode}:${scopePart}:v1`;
}

/** 获取 session 的工具结果落盘目录：~/.code-agent/tmp/<session>/tool-results/ */
export function getToolResultSpillDir(sessionId?: string): string {
  return path.join(
    getUserConfigDir(),
    TOOL_RESULT_SPILL.TMP_DIR,
    sanitizeSegment(sessionId || TOOL_RESULT_SPILL.SHARED_SESSION),
    TOOL_RESULT_SPILL.SUBDIR,
  );
}

// These are the three directories controlled by the archive store, below the configured root.
function isManagedSpillDir(dir: string, allowMissing = false): boolean {
  const sessionDir = path.dirname(dir);
  for (const part of [path.dirname(sessionDir), sessionDir, dir]) {
    try {
      if (!fs.lstatSync(part).isDirectory()) return false;
    } catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
  }
  return true;
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

function getArchiveMetadataPath(filePath: string): string {
  return `${filePath}.archive.json`;
}

function buildArtifactId(options: {
  toolName: string;
  sessionId: string;
  toolCallId?: string;
  sourceMessageId?: string;
  hash: string;
}): string {
  const stableSource = options.toolCallId || options.sourceMessageId || String(Date.now());
  return [
    'tool_result',
    sanitizeSegment(options.sessionId),
    sanitizeSegment(options.toolName),
    sanitizeSegment(stableSource),
    options.hash.slice(0, 12),
  ].join(':');
}

/**
 * Strict scoped archive write (used by PTC ProgramOutcome and strict callers).
 * Requires valid sessionId, principalId, and workspace — never falls back to `shared`.
 */
export function spillStrictToolResultArchive(options: StrictSpillOptions): StrictSpillResult {
  const {
    content, toolName, sessionId, principalId, workspace, permissionScope, sourceTools, untrusted, toolCallId, sourceMessageId,
  } = options;
  if (!content) return { ok: false, code: 'ARCHIVE_EMPTY_CONTENT' };
  const bytes = Buffer.byteLength(content, 'utf-8');
  if (bytes > TOOL_RESULT_SPILL.MAX_SPILL_BYTES) return { ok: false, code: 'ARCHIVE_TOO_LARGE' };
  if (!isValidStrictSessionId(sessionId)) return { ok: false, code: 'ARCHIVE_SESSION_REQUIRED' };
  if (typeof principalId !== 'string' || principalId.trim().length === 0) {
    return { ok: false, code: 'ARCHIVE_PRINCIPAL_REQUIRED' };
  }
  if (typeof workspace !== 'string' || workspace.trim().length === 0) {
    return { ok: false, code: 'ARCHIVE_WORKSPACE_REQUIRED' };
  }

  let writtenFilePath: string | undefined;
  try {
    const now = options.now ?? Date.now();
    const dir = getToolResultSpillDir(sessionId);
    if (!isManagedSpillDir(dir, true)) return { ok: false, code: 'ARCHIVE_WRITE_FAILED' };
    fs.mkdirSync(dir, { recursive: true });
    if (!isManagedSpillDir(dir)) return { ok: false, code: 'ARCHIVE_WRITE_FAILED' };
    const contentHash = sha256(content);
    const sourcePart = toolCallId || sourceMessageId || String(now);
    const fileName = `${sanitizeSegment(toolName)}-${sanitizeSegment(sourcePart)}-${contentHash.slice(0, 12)}.txt`;
    const filePath = path.join(dir, fileName);
    const ttlMs = options.ttlMs ?? TOOL_RESULT_SPILL.STRICT_ARCHIVE_TTL_MS;
    const archiveRef: ToolResultArchiveRef = {
      version: 1,
      artifactId: buildArtifactId({
        toolName,
        sessionId,
        toolCallId,
        sourceMessageId,
        hash: contentHash,
      }),
      filePath,
      toolName,
      sessionId,
      sha256: contentHash,
      bytes,
      createdAt: now,
      reason: options.reason || 'program-outcome-archive',
      ...(toolCallId ? { toolCallId } : {}),
      ...(sourceMessageId ? { sourceMessageId } : {}),
      strict: true,
      principalId: principalId.trim(),
      workspaceDigest: computeWorkspaceDigest(workspace),
      permissionScope: permissionScope?.trim() || resolveArchivePermissionScope(),
      ...(sourceTools?.length ? { sourceTools: [...new Set(sourceTools.map((t) => t.trim()).filter(Boolean))] } : {}),
      ...(untrusted ? { untrusted: true } : {}),
      expiresAt: now + ttlMs,
    };
    const sidecarPath = getArchiveMetadataPath(filePath);
    const existing = readArchiveRefSidecar(sidecarPath);
    if (existing) {
      // A replay may reuse only the same binding; it must not reset expiry or transfer ownership.
      if (existing.strict && existing.artifactId === archiveRef.artifactId && existing.filePath === filePath
        && existing.sha256 === archiveRef.sha256 && existing.untrusted === archiveRef.untrusted
        && JSON.stringify(existing.sourceTools) === JSON.stringify(archiveRef.sourceTools)
        && verifyAndReadToolResultArchive(existing, { sessionId, principalId: archiveRef.principalId, workspace,
          permissionScope: archiveRef.permissionScope, now }).ok) {
        return { ok: true, filePath, archiveRef: existing };
      }
      return { ok: false, code: 'ARCHIVE_WRITE_FAILED' };
    }
    fs.writeFileSync(filePath, content, { encoding: 'utf-8', flag: 'wx' });
    writtenFilePath = filePath;
    fs.writeFileSync(sidecarPath, JSON.stringify(archiveRef, null, 2), { encoding: 'utf-8', flag: 'wx' });
    return { ok: true, filePath, archiveRef };
  } catch {
    if (writtenFilePath) {
      try { fs.rmSync(writtenFilePath, { force: true }); } catch { /* ignore */ }
    }
    return { ok: false, code: 'ARCHIVE_WRITE_FAILED' };
  }
}

/**
 * 把超长工具输出写入磁盘并生成可验证 ArchiveRef；失败或跳过时返回 null。
 *
 * 跳过条件：
 * - 内容为空
 * - 内容已包含落盘提示（防止逐层重复落盘）
 * - 内容超过 MAX_SPILL_BYTES（防止写爆磁盘）
 */
export function spillToolResultArchive(options: SpillOptions): ToolResultSpillResult | null {
  const { content, toolName, sessionId, toolCallId, sourceMessageId } = options;
  if (!content) return null;
  if (content.includes(SPILL_NOTICE_MARKER)) return null;
  const bytes = Buffer.byteLength(content, 'utf-8');
  if (bytes > TOOL_RESULT_SPILL.MAX_SPILL_BYTES) return null;

  try {
    const dir = getToolResultSpillDir(sessionId);
    fs.mkdirSync(dir, { recursive: true });
    const contentHash = sha256(content);
    const resolvedSessionId = sessionId || TOOL_RESULT_SPILL.SHARED_SESSION;
    const sourcePart = toolCallId || sourceMessageId || String(Date.now());
    const fileName = `${sanitizeSegment(toolName)}-${sanitizeSegment(sourcePart)}-${contentHash.slice(0, 12)}.txt`;
    const filePath = path.join(dir, fileName);
    const archiveRef: ToolResultArchiveRef = {
      version: 1,
      artifactId: buildArtifactId({
        toolName,
        sessionId: resolvedSessionId,
        toolCallId,
        sourceMessageId,
        hash: contentHash,
      }),
      filePath,
      toolName,
      sessionId: resolvedSessionId,
      sha256: contentHash,
      bytes,
      createdAt: Date.now(),
      reason: options.reason || 'tool-result-spill',
      ...(toolCallId ? { toolCallId } : {}),
      ...(sourceMessageId ? { sourceMessageId } : {}),
    };
    fs.writeFileSync(filePath, content, 'utf-8');
    fs.writeFileSync(getArchiveMetadataPath(filePath), JSON.stringify(archiveRef, null, 2), 'utf-8');
    return { filePath, archiveRef };
  } catch {
    // 落盘是增强而非保障，任何 fs 错误（磁盘满/权限/只读环境）都静默降级为纯截断
    return null;
  }
}

/**
 * MemoryRead can always be called again, and a role material that was deleted must not live on as an archive file.
 * Its results are shortened without a copy on disk.
 */
export const MEMORY_READ_AGAIN_NOTICE = '\n[Shortened here. For the full text, call MemoryRead again with the same arguments.]';
export function isMemoryReadResult(toolName: unknown): boolean {
  return typeof toolName === 'string' && ['memoryread', 'memory_read'].includes(toolName.toLowerCase());
}

/** 兼容旧调用方：只需要路径时仍返回文件路径，但底层会写 ArchiveRef sidecar。 */
export function spillToolResult(options: SpillOptions): string | null {
  return spillToolResultArchive(options)?.filePath ?? null;
}

export interface ToolResultArchiveReadResult {
  content: string;
  archiveRef: ToolResultArchiveRef;
}

function isContainedInDir(targetPath: string, expectedDir: string): boolean {
  const resolvedExpected = path.resolve(expectedDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedExpected && !resolvedTarget.startsWith(`${resolvedExpected}${path.sep}`)) {
    return false;
  }
  try {
    const realExpected = fs.realpathSync(resolvedExpected);
    const realTarget = fs.realpathSync(resolvedTarget);
    if (realTarget !== realExpected && !realTarget.startsWith(`${realExpected}${path.sep}`)) {
      return false;
    }
    const stat = fs.lstatSync(resolvedTarget);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return true;
}

/** Verify binding, expiry and integrity, returning a typed rejection code on failure. */
function verifyAndReadToolResultArchive(
  archiveRef: ToolResultArchiveRef,
  access?: ToolResultArchiveAccess,
): ArchiveVerifiedReadResult {
  if (access?.revoked) return { ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' };

  const now = access?.now ?? Date.now();
  if (archiveRef.strict) {
    if (!isValidStrictSessionId(access?.sessionId) || !isValidStrictSessionId(archiveRef.sessionId)) {
      return { ok: false, code: 'ARCHIVE_SESSION_REQUIRED' };
    }
    if (access.sessionId !== archiveRef.sessionId) {
      return { ok: false, code: 'ARCHIVE_CROSS_SESSION' };
    }
    if (!access.principalId || !archiveRef.principalId || access.principalId !== archiveRef.principalId) {
      return { ok: false, code: 'ARCHIVE_CROSS_PRINCIPAL' };
    }
    if (!access.workspace || !archiveRef.workspaceDigest
        || computeWorkspaceDigest(access.workspace) !== archiveRef.workspaceDigest) {
      return { ok: false, code: 'ARCHIVE_CROSS_WORKSPACE' };
    }
    if (archiveRef.permissionScope
        && (!access.permissionScope || access.permissionScope !== archiveRef.permissionScope)) {
      return { ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' };
    }
    const requiredTools = new Set(
      [archiveRef.toolName, ...(archiveRef.sourceTools ?? [])]
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    );
    if (access.deniedToolNames?.some((name) => requiredTools.has(name.trim().toLowerCase()))) {
      return { ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' };
    }
    if (access.allowedToolNames && access.allowedToolNames.length > 0) {
      const allowed = new Set(access.allowedToolNames.map((name) => name.trim().toLowerCase()));
      if (!allowed.has(TOOL_RESULT_SPILL.ARCHIVE_TOOL_NAME)
          || [...requiredTools].some((tool) => !allowed.has(tool))) {
        return { ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' };
      }
    }
  } else if (access?.sessionId && archiveRef.sessionId !== TOOL_RESULT_SPILL.SHARED_SESSION
      && archiveRef.sessionId !== access.sessionId) {
    return { ok: false, code: 'ARCHIVE_CROSS_SESSION' };
  }

  if (typeof archiveRef.expiresAt === 'number' && now >= archiveRef.expiresAt) {
    return { ok: false, code: 'ARCHIVE_EXPIRED' };
  }

  try {
    const expectedDir = path.resolve(getToolResultSpillDir(archiveRef.sessionId));
    const resolvedFilePath = path.resolve(archiveRef.filePath);
    if (!isManagedSpillDir(expectedDir) || !isContainedInDir(resolvedFilePath, expectedDir)) {
      return { ok: false, code: 'ARCHIVE_INVALID' };
    }

    const content = fs.readFileSync(resolvedFilePath, 'utf-8');
    const bytes = Buffer.byteLength(content, 'utf-8');
    if (bytes !== archiveRef.bytes) return { ok: false, code: 'ARCHIVE_INVALID' };
    if (sha256(content) !== archiveRef.sha256) return { ok: false, code: 'ARCHIVE_INVALID' };

    return { ok: true, content, archiveRef };
  } catch {
    return { ok: false, code: 'ARCHIVE_INVALID' };
  }
}

/** 读取并校验 archived tool result；hash/bytes/session/path/strict scope 任一不匹配都拒绝返回。 */
export function readToolResultArchive(
  archiveRef: ToolResultArchiveRef,
  access?: ToolResultArchiveAccess,
): ToolResultArchiveReadResult | null {
  const verified = verifyAndReadToolResultArchive(archiveRef, access);
  return verified.ok ? { content: verified.content, archiveRef: verified.archiveRef } : null;
}

function parseArchiveSessionId(artifactId: string): string | null {
  const parts = artifactId.split(':');
  return parts.length >= 2 && parts[0] === 'tool_result' ? parts[1] : null;
}

function readArchiveRefSidecar(filePath: string): ToolResultArchiveRef | null {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ToolResultArchiveRef;
    if (parsed?.version !== 1 || typeof parsed.artifactId !== 'string' || typeof parsed.filePath !== 'string'
        || typeof parsed.sessionId !== 'string' || typeof parsed.sha256 !== 'string' || typeof parsed.bytes !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function findArchiveInSessionDir(artifactId: string, candidateSessionId: string): ToolResultArchiveRef | null {
  const dir = getToolResultSpillDir(candidateSessionId);
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.archive.json')) continue;
      const archiveRef = readArchiveRefSidecar(path.join(dir, entry.name));
      if (archiveRef?.artifactId === artifactId) return archiveRef;
    }
  } catch {
    // Missing session archive directory is normal.
  }
  return null;
}

/**
 * Resolve an artifact_id and read it with explicit rejection codes for cross-session,
 * missing-session, cross-principal, cross-workspace, revoked, expired, or corrupted archives.
 */
export function resolveAndReadToolResultArchive(
  artifactId: string,
  access: ToolResultArchiveAccess,
): ArchiveVerifiedReadResult {
  if (access.revoked) return { ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' };
  const parsedSessionId = parseArchiveSessionId(artifactId);

  // Any caller may look in the directory its own spills go to, including a tool context without a
  // session. Strict refs found there are still held to the full binding by the verifier.
  if (access.sessionId) {
    const own = findArchiveInSessionDir(artifactId, access.sessionId);
    if (own) return verifyAndReadToolResultArchive(own, access);
  }

  // Detect cross-session or missing-session references to strict archives without returning content.
  if (parsedSessionId && parsedSessionId !== access.sessionId && parsedSessionId !== TOOL_RESULT_SPILL.SHARED_SESSION) {
    const foreign = findArchiveInSessionDir(artifactId, parsedSessionId);
    if (foreign) {
      if (foreign.strict) {
        return {
          ok: false,
          code: isValidStrictSessionId(access.sessionId) ? 'ARCHIVE_CROSS_SESSION' : 'ARCHIVE_SESSION_REQUIRED',
        };
      }
      // Legacy non-strict archive only when caller had no conflicting session.
      if (!isValidStrictSessionId(access.sessionId)) {
        return verifyAndReadToolResultArchive(foreign, access);
      }
      return { ok: false, code: 'ARCHIVE_CROSS_SESSION' };
    }
  }

  // Legacy shared fallback ONLY for non-strict archives.
  const sharedRef = findArchiveInSessionDir(artifactId, TOOL_RESULT_SPILL.SHARED_SESSION);
  if (sharedRef) {
    if (sharedRef.strict) return { ok: false, code: 'ARCHIVE_SESSION_REQUIRED' };
    return verifyAndReadToolResultArchive(sharedRef, access);
  }

  return { ok: false, code: 'ARCHIVE_NOT_FOUND' };
}

/** 在当前 session/shared/session-encoded artifactId 下查找 archive ref sidecar（strict 归档禁止跨会话或共享兜底）。 */
export function findToolResultArchiveRef(
  artifactId: string,
  sessionId?: string,
): ToolResultArchiveRef | null {
  if (sessionId) {
    const own = findArchiveInSessionDir(artifactId, sessionId);
    if (own) {
      if (own.strict && (!isValidStrictSessionId(sessionId) || own.sessionId !== sessionId)) return null;
      return own;
    }
  }

  const parsedSessionId = parseArchiveSessionId(artifactId);
  const fallbackSessionIds = Array.from(
    new Set(
      [parsedSessionId, TOOL_RESULT_SPILL.SHARED_SESSION]
        .filter((value): value is string => Boolean(value) && value !== sessionId),
    ),
  );

  for (const candidateSessionId of fallbackSessionIds) {
    const archiveRef = findArchiveInSessionDir(artifactId, candidateSessionId);
    if (!archiveRef) continue;
    // Strict archives NEVER resolve via parsedSessionId or shared fallback.
    if (archiveRef.strict) continue;
    return archiveRef;
  }

  return null;
}

/**
 * Delete all tool-result spill archives for a deleted session. Never touches `shared`, nor files
 * whose sidecar names another session: distinct ids can map to one sanitized directory.
 */
export async function removeSessionToolResultSpills(
  sessionId: string | undefined,
): Promise<ToolResultSpillCleanupResult> {
  if (!isValidStrictSessionId(sessionId)) return { deletedFiles: 0, removedDir: false };
  const spillDir = getToolResultSpillDir(sessionId);
  if (!isManagedSpillDir(spillDir)) return { deletedFiles: 0, removedDir: false };
  const sessionTmpDir = path.dirname(spillDir);
  let deletedFiles = 0;
  let removedDir = false;
  try {
    const entries = fs.readdirSync(spillDir, { withFileTypes: true });
    const foreign = new Set<string>();
    for (const { name } of entries) {
      if (!name.endsWith('.archive.json')) continue;
      const owner = readArchiveRefSidecar(path.join(spillDir, name))?.sessionId;
      if (owner !== undefined && owner !== sessionId) foreign.add(name).add(name.slice(0, -'.archive.json'.length));
    }
    for (const entry of entries) {
      const target = path.join(spillDir, entry.name);
      if (!entry.isFile() || entry.isSymbolicLink() || foreign.has(entry.name)) continue;
      fs.rmSync(target, { force: true });
      deletedFiles += 1;
    }
    try {
      fs.rmdirSync(spillDir);
      removedDir = true;
    } catch {
      // Directory not empty or already gone.
    }
    try {
      fs.rmdirSync(sessionTmpDir);
    } catch {
      // Other tmp files may still exist under session dir.
    }
  } catch {
    // Missing spill dir is normal.
  }
  return { deletedFiles, removedDir };
}

/**
 * Auditable retention sweep across `~/.code-agent/tmp/<session>/tool-results/`.
 * Deletes expired archives (`expiresAt <= now` or age > `maxAgeMs`) and enforces
 * `maxTotalBytes` oldest-first, removing paired `.txt` + `.archive.json` files.
 */
export async function sweepToolResultSpillArchives(options?: {
  now?: number;
  maxAgeMs?: number;
  maxTotalBytes?: number;
}): Promise<ToolResultSpillRetentionResult> {
  const now = options?.now ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? TOOL_RESULT_SPILL.RETENTION_MAX_AGE_MS;
  const maxTotalBytes = options?.maxTotalBytes ?? TOOL_RESULT_SPILL.RETENTION_MAX_TOTAL_BYTES;
  const tmpRoot = path.join(getUserConfigDir(), TOOL_RESULT_SPILL.TMP_DIR);

  let deleted = 0;
  let deletedExpired = 0;
  let deletedOverQuota = 0;
  let failed = 0;

  interface RetainedArchive {
    payloadPath: string;
    sidecarPath: string;
    spillDir: string;
    bytes: number;
    sortTime: number;
  }

  const survivors: RetainedArchive[] = [];
  const touchedDirs = new Set<string>();

  const removePair = (payloadPath: string, sidecarPath?: string): boolean => {
    try {
      fs.rmSync(payloadPath, { force: true });
      if (sidecarPath) fs.rmSync(sidecarPath, { force: true });
      return true;
    } catch {
      failed += 1;
      return false;
    }
  };

  let sessionEntries: fs.Dirent[];
  try {
    sessionEntries = fs.readdirSync(tmpRoot, { withFileTypes: true });
  } catch {
    return { deleted: 0, deletedExpired: 0, deletedOverQuota: 0, failed: 0 };
  }

  for (const sessionEntry of sessionEntries) {
    if (!sessionEntry.isDirectory() || sessionEntry.isSymbolicLink()) continue;
    const spillDir = path.join(tmpRoot, sessionEntry.name, TOOL_RESULT_SPILL.SUBDIR);
    if (!isManagedSpillDir(spillDir)) continue;
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(spillDir, { withFileTypes: true });
    } catch {
      continue;
    }
    touchedDirs.add(spillDir);
    const seenPayloads = new Set<string>();

    for (const file of files) {
      if (!file.isFile() || file.isSymbolicLink()) continue;
      if (!file.name.endsWith('.archive.json')) continue;
      const sidecarPath = path.join(spillDir, file.name);
      const payloadPath = sidecarPath.slice(0, -'.archive.json'.length);
      seenPayloads.add(payloadPath);
      const ref = readArchiveRefSidecar(sidecarPath);
      let mtimeMs = now;
      let fileSize = 0;
      try {
        const stat = fs.lstatSync(payloadPath);
        if (stat.isFile() && !stat.isSymbolicLink()) {
          mtimeMs = stat.mtimeMs;
          fileSize = stat.size;
        }
      } catch {
        // Payload missing -> orphaned sidecar; delete immediately.
        if (removePair(sidecarPath)) {
          deleted += 1;
          deletedExpired += 1;
        }
        continue;
      }

      const expiredByTtl = typeof ref?.expiresAt === 'number' && now >= ref.expiresAt;
      const createdAt = ref?.createdAt ?? mtimeMs;
      const expiredByAge = now - createdAt >= maxAgeMs;
      if (!ref || expiredByTtl || expiredByAge) {
        if (removePair(payloadPath, sidecarPath)) {
          deleted += 1;
          deletedExpired += 1;
        }
        continue;
      }

      survivors.push({
        payloadPath,
        sidecarPath,
        spillDir,
        bytes: fileSize || ref.bytes,
        sortTime: createdAt,
      });
    }

    // Clean orphaned payload files without a sidecar that exceed maxAgeMs.
    for (const file of files) {
      if (!file.isFile() || file.isSymbolicLink() || file.name.endsWith('.archive.json')) continue;
      const payloadPath = path.join(spillDir, file.name);
      if (seenPayloads.has(payloadPath)) continue;
      try {
        const stat = fs.lstatSync(payloadPath);
        if (now - stat.mtimeMs >= maxAgeMs) {
          if (removePair(payloadPath)) {
            deleted += 1;
            deletedExpired += 1;
          }
        }
      } catch {
        failed += 1;
      }
    }
  }

  let totalBytes = survivors.reduce((sum, item) => sum + item.bytes, 0);
  if (totalBytes > maxTotalBytes) {
    survivors.sort((a, b) => a.sortTime - b.sortTime);
    for (const item of survivors) {
      if (totalBytes <= maxTotalBytes) break;
      if (removePair(item.payloadPath, item.sidecarPath)) {
        deleted += 1;
        deletedOverQuota += 1;
        totalBytes -= item.bytes;
      }
    }
  }

  for (const spillDir of touchedDirs) {
    try { fs.rmdirSync(spillDir); } catch { /* not empty */ }
    try { fs.rmdirSync(path.dirname(spillDir)); } catch { /* not empty */ }
  }

  return { deleted, deletedExpired, deletedOverQuota, failed };
}

/** 构造落盘路径提示文本（附加在截断输出尾部，模型可见） */
export function buildSpillNotice(filePathOrRef: string | ToolResultArchiveRef): string {
  if (typeof filePathOrRef === 'string') {
    return `\n${SPILL_NOTICE_MARKER} ${filePathOrRef} — use Read/Grep on this file to inspect the full output.]`;
  }
  return (
    `\n${SPILL_NOTICE_MARKER} ${filePathOrRef.filePath} — ` +
    `archive=${filePathOrRef.artifactId}; sha256=${filePathOrRef.sha256.slice(0, 12)}; bytes=${filePathOrRef.bytes}; ` +
    'use Read/Grep on this file to inspect the full output.]'
  );
}
