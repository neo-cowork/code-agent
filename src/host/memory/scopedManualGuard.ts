// ============================================================================
// Scoped Manual Guard — 角色层 / 项目层手动编辑保护与同域冲突候选管理
// ============================================================================
//
// 单一防线（runRoleWriteBack + MemoryWriteHandler 共用）：
// 1. 归一化目标 ID：role:<roleId>:<filename> / project:<projectKey>:<filename>
// 2. 同 entryId 串行锁：协调 manual edit、automatic write 与 candidate review，
//    保证检查 → 落盘 → 记账原子化，交错的手动编辑一定胜出。
// 3. 查最新 journal actor：若最新为 user_manual 且磁盘原文件存在：
//    - 归一化正文相同 → 跳过（保留原文件与 user_manual 来源，不写新日志）
//    - 归一化正文不同 → 写入同域 candidates/ 候选文件（附 base_hash + supersedes），
//      原文件、索引与原条目 journal 一律不动；候选创建单独记在候选 entryId 下。
// 4. 采纳/拒绝走显式同域 review：采纳前必须在锁内校验 base_hash 新鲜度，
//    已拒绝或基线过期的候选绝不能改写原条目。
// ============================================================================

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ROLE_ASSETS } from '../../shared/constants';
import type {
  MemoryChangeActor,
  MemoryChangeJournalContext,
  MemoryEntry,
  MemoryEntryBatchReviewRequest,
  MemoryEntryBatchReviewResult,
  MemoryEntryStatus,
} from '../../shared/contract/memory';
import type { RolePanelMemoryCandidate } from '../../shared/contract/roleAssets';
import { normalizeForCompare } from '../lightMemory/manualMemoryGuard';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import {
  getProjectCandidatesDir,
  getProjectKey,
  getProjectMemoriesDir,
  getProjectsRootDir,
  getRoleCandidatesDir,
  getRoleMemoriesDir,
  isSafeRoleId,
} from '../services/roleAssets/roleAssetPaths';
import {
  guardText,
  readScopedMemory,
  sanitizeMemoryFilename,
  updateScopedIndex,
  writeScopedMemory,
  type RoleMemoryEntry,
  type ScopedMemoryTarget,
} from '../services/roleAssets/roleAssetService';
import { batchReviewMemoryEntries } from './memoryEntryReview';
import type { MemoryEntryDatabase } from './memoryEntryRuntime';
import { journalScopedMemoryChange } from './scopedMemoryJournal';

const logger = createLogger('ScopedManualGuard');

const PROJECT_CANDIDATE_PREFIX = 'project-candidate:';
const ROLE_CANDIDATE_PREFIX = 'role-candidate:';
const PROJECT_MEMORY_SEGMENT = 'memory';
const ENTRY_STATUSES = new Set<MemoryEntryStatus>(['candidate', 'active', 'rejected', 'stale', 'archived']);

// ----------------------------------------------------------------------------
// Per-entryId async lock
// ----------------------------------------------------------------------------

const entryLocks = new Map<string, Promise<unknown>>();

export async function withScopedMemoryLock<T>(entryId: string, fn: () => Promise<T>): Promise<T> {
  const prev = entryLocks.get(entryId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current, () => current);
  entryLocks.set(entryId, tail);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (entryLocks.get(entryId) === tail) {
      entryLocks.delete(entryId);
    }
  }
}

// ----------------------------------------------------------------------------
// Entry ID normalization & parsing
// ----------------------------------------------------------------------------

export function buildScopedMemoryEntryId(target: ScopedMemoryTarget, filename: string): string {
  const sanitized = sanitizeMemoryFilename(filename);
  if (target.scope === 'role') {
    if (!target.roleId) throw new Error('role scope requires roleId');
    return `role:${target.roleId}:${sanitized}`;
  }
  if (!target.workspacePath) throw new Error('project scope requires workspacePath');
  return `project:${getProjectKey(target.workspacePath)}:${sanitized}`;
}

function buildScopedCandidateEntryId(target: ScopedMemoryTarget, candidateFilename: string): string {
  const sanitized = sanitizeMemoryFilename(candidateFilename);
  if (target.scope === 'role') {
    if (!target.roleId) throw new Error('role scope requires roleId');
    return `${ROLE_CANDIDATE_PREFIX}${target.roleId}:${sanitized}`;
  }
  if (!target.workspacePath) throw new Error('project scope requires workspacePath');
  return `${PROJECT_CANDIDATE_PREFIX}${getProjectKey(target.workspacePath)}:${sanitized}`;
}

function isSafeDirName(name: string): boolean {
  if (!name.trim()) return false;
  if (name !== path.basename(name)) return false;
  if (name === '.' || name === '..') return false;
  return !/[/\\\0]/.test(name);
}

export function isProjectScopedCandidateEntryId(entryId: string): boolean {
  return entryId.startsWith(PROJECT_CANDIDATE_PREFIX);
}

function parseProjectCandidateEntryId(entryId: string): { projectKey: string; filename: string } | null {
  if (!entryId.startsWith(PROJECT_CANDIDATE_PREFIX)) return null;
  const rest = entryId.slice(PROJECT_CANDIDATE_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const projectKey = rest.slice(0, sep);
  const filename = rest.slice(sep + 1);
  if (!isSafeDirName(projectKey)) return null;
  try {
    return { projectKey, filename: sanitizeMemoryFilename(filename) };
  } catch {
    return null;
  }
}

function parseRoleCandidateEntryId(entryId: string): { roleId: string; filename: string } | null {
  if (!entryId.startsWith(ROLE_CANDIDATE_PREFIX)) return null;
  const rest = entryId.slice(ROLE_CANDIDATE_PREFIX.length);
  const sep = rest.lastIndexOf(':');
  if (sep <= 0) return null;
  const roleId = rest.slice(0, sep);
  const filename = rest.slice(sep + 1);
  if (!isSafeRoleId(roleId)) return null;
  try {
    return { roleId, filename: sanitizeMemoryFilename(filename) };
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------
// Frontmatter & hashing helpers
// ----------------------------------------------------------------------------

interface ParsedScopedFile {
  frontmatterLines: string[];
  fields: Record<string, string>;
  body: string;
}

function leadingHeader(content: string): RegExpMatchArray | null {
  const match = content.match(/^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match?.[1].split(/\r?\n/).every((line) => /^[a-zA-Z_][a-zA-Z0-9_-]*:[ \t]*.*$/.test(line))) {
    return null;
  }
  return match;
}

function stripLeadingHeaders(content: string): string {
  let body = content;
  let header = leadingHeader(body);
  while (header) {
    body = body.slice(header[0].length).trim();
    header = leadingHeader(body);
  }
  return body;
}

/** 只拆最外层 frontmatter 围栏，绝不剥离正文开头的次级 YAML 头（防手动兜底重写截断正文）。 */
function parseOuterFrontmatterOnly(raw: string): ParsedScopedFile {
  const match = raw.match(/^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { frontmatterLines: [], fields: {}, body: raw.trim() };
  const lines = match[1].split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (const line of lines) {
    const kv = line.match(/^([a-zA-Z_][a-zA-Z0-9_-]*):[ \t]*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return {
    frontmatterLines: lines,
    fields,
    body: raw.slice(match[0].length).replace(/^\r?\n/, '').trimEnd(),
  };
}

function parseScopedFile(raw: string): ParsedScopedFile {
  const outer = parseOuterFrontmatterOnly(raw);
  return {
    frontmatterLines: outer.frontmatterLines,
    fields: outer.fields,
    body: stripLeadingHeaders(outer.body).trim(),
  };
}

async function readOriginalStrict(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function computeBaseHash(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function buildCandidateFilename(originalFilename: string, normalizedContentHash: string, baseHash: string): string {
  const stem = originalFilename.slice(0, -'.md'.length).slice(0, 64);
  return `${stem}-pending-${normalizedContentHash}-${baseHash.slice(0, 8)}.md`;
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function setFrontmatterField(lines: string[], key: string, value: string): string[] {
  const idx = lines.findIndex((line) => line.startsWith(`${key}:`));
  const next = [...lines];
  const entry = `${key}: ${value}`;
  if (idx >= 0) next[idx] = entry;
  else next.push(entry);
  return next;
}

function serializeFrontmatterFile(lines: string[], body: string): string {
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`;
}

function normalizeStatus(raw: string | undefined): MemoryEntryStatus {
  return raw && ENTRY_STATUSES.has(raw as MemoryEntryStatus) ? (raw as MemoryEntryStatus) : 'candidate';
}

function displayPath(filePath: string, homeDir: string = os.homedir()): string {
  const resolvedHome = path.resolve(homeDir);
  if (filePath === resolvedHome || filePath.startsWith(`${resolvedHome}${path.sep}`)) {
    return `~${filePath.slice(resolvedHome.length)}`;
  }
  return filePath;
}

function compactText(value: string, limit: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, limit);
}

// ----------------------------------------------------------------------------
// Directory & journal helpers
// ----------------------------------------------------------------------------

function resolveTargetPaths(target: ScopedMemoryTarget): { memoriesDir: string; candidatesDir: string } {
  if (target.scope === 'role') {
    if (!target.roleId) throw new Error('role scope requires roleId');
    return {
      memoriesDir: getRoleMemoriesDir(target.roleId),
      candidatesDir: getRoleCandidatesDir(target.roleId),
    };
  }
  if (!target.workspacePath) throw new Error('project scope requires workspacePath');
  return {
    memoriesDir: getProjectMemoriesDir(target.workspacePath),
    candidatesDir: getProjectCandidatesDir(target.workspacePath),
  };
}

function projectPathsByKey(projectKey: string): {
  memoriesDir: string;
  candidatesDir: string;
  indexPath: string;
  metaPath: string;
} {
  const projectDir = path.join(getProjectsRootDir(), projectKey);
  const memoryDir = path.join(projectDir, PROJECT_MEMORY_SEGMENT);
  return {
    memoriesDir: path.join(memoryDir, ROLE_ASSETS.MEMORIES_SUBDIR),
    candidatesDir: path.join(memoryDir, ROLE_ASSETS.CANDIDATES_SUBDIR),
    indexPath: path.join(memoryDir, ROLE_ASSETS.INDEX_FILENAME),
    metaPath: path.join(projectDir, ROLE_ASSETS.META_FILENAME),
  };
}

async function readProjectWorkspacePath(projectKey: string): Promise<string | null> {
  try {
    const meta = JSON.parse(await fs.readFile(projectPathsByKey(projectKey).metaPath, 'utf-8')) as { workspacePath?: unknown };
    return typeof meta.workspacePath === 'string' && meta.workspacePath.trim() ? meta.workspacePath : null;
  } catch {
    return null;
  }
}

type JournalLookupResult =
  | { status: 'found'; actor: MemoryChangeActor }
  | { status: 'empty' }
  | { status: 'unavailable'; reason: string };

const MANUAL_GUARD_FIELD = 'manual_guard';
const MANUAL_GUARD_VALUE = 'user_manual';

function hasManualFallbackMarker(parsed: ParsedScopedFile): boolean {
  return parsed.fields[MANUAL_GUARD_FIELD] === MANUAL_GUARD_VALUE;
}

function lookupLatestJournalActor(entryId: string): JournalLookupResult {
  try {
    const db = getDatabase();
    if (db.isReady === false) {
      return { status: 'unavailable', reason: 'database-not-ready' };
    }
    const rows = db.listMemoryJournal({ entryId, limit: 1 });
    const latest = rows[0];
    if (!latest) return { status: 'empty' };
    return { status: 'found', actor: latest.actor };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn('Scoped memory journal lookup failed (preserving existing entry)', {
      entryId,
      reason,
    });
    return { status: 'unavailable', reason };
  }
}

/**
 * 记账手动保存：优先追加 user_manual journal 行；若数据库未就绪或追加失败，
 * 在原文件 frontmatter 写入 manual_guard: user_manual 作为兜底标记，确保
 * 手动保存成功后不会因日志故障而失去保护。
 */
export async function recordManualScopedMemorySave(params: {
  entryId: string;
  filePath: string;
  beforeRaw: string | null;
  afterRaw: string;
  onJournalError?: (error: unknown) => void;
}): Promise<string> {
  try {
    const db = getDatabase();
    if (db.isReady === false) {
      throw new Error('database not ready');
    }
    journalScopedMemoryChange(params.entryId, params.beforeRaw, params.afterRaw, { actor: 'user_manual' });
    return params.afterRaw;
  } catch (error) {
    params.onJournalError?.(error);
    const parsed = parseOuterFrontmatterOnly(params.afterRaw);
    if (hasManualFallbackMarker(parsed)) {
      return params.afterRaw;
    }
    const lines = setFrontmatterField(parsed.frontmatterLines, MANUAL_GUARD_FIELD, MANUAL_GUARD_VALUE);
    const markedRaw = serializeFrontmatterFile(lines, parsed.body);
    await fs.writeFile(params.filePath, markedRaw, 'utf-8');
    return markedRaw;
  }
}

function tryAppendJournal(
  entryId: string,
  before: string | null,
  after: string,
  journal: MemoryChangeJournalContext,
  onJournalError?: (entryId: string, error: unknown) => void,
): void {
  try {
    const db = getDatabase();
    if (db.isReady === false) return;
    journalScopedMemoryChange(entryId, before, after, journal);
  } catch (error) {
    if (onJournalError) {
      onJournalError(entryId, error);
    } else {
      logger.warn('Scoped memory journal append failed (memory write kept)', {
        entryId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// ----------------------------------------------------------------------------
// Shared automatic write guard
// ----------------------------------------------------------------------------

type GuardedScopedWriteOutcome =
  | 'written'
  | 'skipped-equivalent'
  | 'diverted-to-candidate'
  | 'skipped-known'
  | 'skipped-closed';

interface GuardedScopedWriteInput {
  target: ScopedMemoryTarget;
  entry: RoleMemoryEntry;
  journal: MemoryChangeJournalContext;
  writeFile?: Parameters<typeof writeScopedMemory>[2];
  onJournalError?: (entryId: string, error: unknown) => void;
}

interface GuardedScopedWriteResult {
  outcome: GuardedScopedWriteOutcome;
  entryId: string;
  filePath: string;
  candidateEntryId?: string;
  candidatePath?: string;
}

export async function writeScopedMemoryWithGuard(input: GuardedScopedWriteInput): Promise<GuardedScopedWriteResult> {
  const filename = sanitizeMemoryFilename(input.entry.filename);
  // Validate/guard text before reading or writing anything so blocked inputs leave no side effects.
  const safeName = singleLine(guardText(input.entry.name, 1_000));
  const safeDescription = singleLine(guardText(input.entry.description, 2_000));
  const safeContent = guardText(stripLeadingHeaders(input.entry.content), 50_000);

  const entryId = buildScopedMemoryEntryId(input.target, filename);
  const dirs = resolveTargetPaths(input.target);
  const targetFilePath = path.join(dirs.memoriesDir, filename);

  return withScopedMemoryLock(entryId, async () => {
    const currentRaw = await readOriginalStrict(targetFilePath);
    const currentParsed = currentRaw !== null ? parseScopedFile(currentRaw) : null;
    const lookup = currentRaw !== null ? lookupLatestJournalActor(entryId) : ({ status: 'empty' } as const);
    const isManuallyProtected = currentRaw !== null && (
      lookup.status === 'unavailable'
      || (lookup.status === 'found' && lookup.actor === 'user_manual')
      || (currentParsed !== null && hasManualFallbackMarker(currentParsed))
    );

    if (isManuallyProtected && currentParsed !== null) {
      if (normalizeForCompare(safeContent) === normalizeForCompare(currentParsed.body)) {
        logger.info('Scoped manual write guard: skipped equivalent body', {
          entryId,
          actor: input.journal.actor,
          lookupStatus: lookup.status,
        });
        return { outcome: 'skipped-equivalent', entryId, filePath: targetFilePath };
      }

      const baseHash = computeBaseHash(currentRaw);
      const contentHash = createHash('sha256').update(normalizeForCompare(safeContent)).digest('hex').slice(0, 8);
      const candidateFilename = buildCandidateFilename(filename, contentHash, baseHash);
      const candidateEntryId = buildScopedCandidateEntryId(input.target, candidateFilename);
      const candidatePath = path.join(dirs.candidatesDir, candidateFilename);

      await fs.mkdir(dirs.candidatesDir, { recursive: true });
      const candidateRaw = [
        '---',
        `name: ${safeName}`,
        `description: ${safeDescription}`,
        `scope: ${input.target.scope}`,
        'status: candidate',
        `supersedes: ${filename}`,
        `target_entry_id: ${entryId}`,
        `base_hash: ${baseHash}`,
        `source_actor: ${input.journal.actor}`,
        `created: ${new Date().toISOString().slice(0, 10)}`,
        '---',
        '',
        safeContent,
        '',
      ].join('\n');

      try {
        await fs.writeFile(candidatePath, candidateRaw, { encoding: 'utf-8', flag: 'wx' });
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        if (err.code === 'EEXIST') {
          let existingStatus: MemoryEntryStatus;
          try {
            const existingRaw = await fs.readFile(candidatePath, 'utf-8');
            existingStatus = normalizeStatus(parseOuterFrontmatterOnly(existingRaw).fields.status);
          } catch {
            existingStatus = 'rejected';
          }
          const outcome: GuardedScopedWriteOutcome = existingStatus === 'candidate'
            ? 'skipped-known'
            : 'skipped-closed';
          logger.info('Scoped manual write guard: candidate already exists', {
            entryId,
            candidateEntryId,
            actor: input.journal.actor,
            existingStatus,
            outcome,
          });
          return {
            outcome,
            entryId,
            filePath: targetFilePath,
            candidateEntryId,
            candidatePath,
          };
        }
        throw error;
      }

      tryAppendJournal(candidateEntryId, null, candidateRaw, input.journal, input.onJournalError);
      logger.info('Scoped manual write guard: diverted conflicting write to candidate', {
        entryId,
        candidateEntryId,
        actor: input.journal.actor,
      });
      return {
        outcome: 'diverted-to-candidate',
        entryId,
        filePath: targetFilePath,
        candidateEntryId,
        candidatePath,
      };
    }

    const writtenPath = await writeScopedMemory(input.target, {
      filename,
      name: safeName,
      description: safeDescription,
      content: safeContent,
    }, input.writeFile);
    const afterRaw = await fs.readFile(writtenPath, 'utf-8');
    tryAppendJournal(entryId, currentRaw, afterRaw, input.journal, input.onJournalError);
    return {
      outcome: 'written',
      entryId,
      filePath: writtenPath,
    };
  });
}

// ----------------------------------------------------------------------------
// Candidate listing (Role detail & Project Settings overlay)
// ----------------------------------------------------------------------------

export async function listRoleMemoryCandidates(roleId: string): Promise<Map<string, RolePanelMemoryCandidate[]>> {
  const result = new Map<string, RolePanelMemoryCandidate[]>();
  if (!isSafeRoleId(roleId)) return result;

  const candidatesDir = getRoleCandidatesDir(roleId);
  let filenames: string[];
  try {
    filenames = (await fs.readdir(candidatesDir)).filter((name) => name.endsWith('.md'));
  } catch {
    return result;
  }

  const originalHashCache = new Map<string, string | null>();
  const getOriginalHash = async (supersedes: string): Promise<string | null> => {
    if (originalHashCache.has(supersedes)) return originalHashCache.get(supersedes) ?? null;
    const raw = await readScopedMemory({ scope: 'role', roleId }, supersedes);
    const hash = raw === null ? null : computeBaseHash(raw);
    originalHashCache.set(supersedes, hash);
    return hash;
  };

  for (const filename of filenames) {
    const filePath = path.join(candidatesDir, filename);
    try {
      const [raw, stat] = await Promise.all([fs.readFile(filePath, 'utf-8'), fs.stat(filePath)]);
      const parsed = parseScopedFile(raw);
      if (normalizeStatus(parsed.fields.status) !== 'candidate') continue;
      const supersedes = parsed.fields.supersedes;
      if (!supersedes) continue;
      const currentHash = await getOriginalHash(supersedes);
      const stale = !parsed.fields.base_hash || currentHash !== parsed.fields.base_hash;
      const candidate: RolePanelMemoryCandidate = {
        candidateId: `${ROLE_CANDIDATE_PREFIX}${roleId}:${filename}`,
        filename,
        supersedes,
        name: parsed.fields.name || filename.replace(/\.md$/, ''),
        description: parsed.fields.description || '',
        content: parsed.body,
        updatedAt: stat.mtime.toISOString(),
        stale,
        ...(parsed.fields.source_actor ? { actor: parsed.fields.source_actor } : {}),
      };
      const list = result.get(supersedes) ?? [];
      list.push(candidate);
      result.set(supersedes, list);
    } catch (error) {
      logger.warn('Failed to read role memory candidate', {
        roleId,
        filename,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const list of result.values()) {
    list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }
  return result;
}

async function projectCandidateFileToEntry(
  projectKey: string,
  filename: string,
  raw: string,
  mtimeMs: number,
  workspacePath: string | null,
): Promise<MemoryEntry | null> {
  const parsed = parseScopedFile(raw);
  const supersedes = parsed.fields.supersedes;
  if (!supersedes) return null;

  const paths = projectPathsByKey(projectKey);
  const targetEntryId = parsed.fields.target_entry_id || `project:${projectKey}:${supersedes}`;
  let currentHash: string | null;
  try {
    const originalRaw = await fs.readFile(path.join(paths.memoriesDir, sanitizeMemoryFilename(supersedes)), 'utf-8');
    currentHash = computeBaseHash(originalRaw);
  } catch {
    currentHash = null;
  }
  const baseHash = parsed.fields.base_hash || '';
  const stale = !baseHash || currentHash !== baseHash;
  const createdAt = (parsed.fields.created ? Date.parse(parsed.fields.created) : Number.NaN) || mtimeMs;
  const status = normalizeStatus(parsed.fields.status);

  return {
    id: `${PROJECT_CANDIDATE_PREFIX}${projectKey}:${filename}`,
    schemaVersion: 2,
    status,
    deprecatedBy: null,
    supersedes,
    kind: 'project',
    scope: 'project',
    title: parsed.fields.name || filename.replace(/\.md$/, ''),
    summary: parsed.fields.description || compactText(parsed.body, 160),
    content: parsed.body,
    source: {
      kind: 'light_file',
      sourceOfTruth: 'light_file',
      filePath: filename,
      label: displayPath(path.join(paths.candidatesDir, filename)),
    },
    evidence: [{ filePath: supersedes, source: 'scoped-manual-guard' }],
    projectPath: workspacePath,
    sessionId: null,
    confidence: 1,
    createdAt,
    updatedAt: mtimeMs,
    scopedCandidate: {
      targetEntryId,
      stale,
      baseHash,
    },
  };
}

export async function listProjectScopedCandidateEntries(): Promise<MemoryEntry[]> {
  const projectsRoot = getProjectsRootDir();
  let projectDirs: Dirent[];
  try {
    projectDirs = await fs.readdir(projectsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const entries: MemoryEntry[] = [];
  for (const dir of projectDirs) {
    if (!dir.isDirectory() || !isSafeDirName(dir.name)) continue;
    const paths = projectPathsByKey(dir.name);
    let filenames: string[];
    try {
      filenames = (await fs.readdir(paths.candidatesDir)).filter((name) => name.endsWith('.md'));
    } catch {
      continue;
    }
    const workspacePath = await readProjectWorkspacePath(dir.name);
    for (const filename of filenames) {
      const filePath = path.join(paths.candidatesDir, filename);
      try {
        const [raw, stat] = await Promise.all([fs.readFile(filePath, 'utf-8'), fs.stat(filePath)]);
        const entry = await projectCandidateFileToEntry(dir.name, filename, raw, stat.mtimeMs, workspacePath);
        // Only surface pending candidates in Settings > Memory; rejected/archived files stay on disk
        // solely for retry deduplication so rejected suggestions never linger as undeletable rows.
        if (entry?.status === 'candidate') entries.push(entry);
      } catch (error) {
        logger.warn('Failed to read project memory candidate', {
          projectKey: dir.name,
          filename,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ----------------------------------------------------------------------------
// Deliberate scoped candidate review (Role + Project)
// ----------------------------------------------------------------------------

type ScopedReviewFailureReason = 'invalid-id' | 'not-found' | 'not-candidate' | 'stale-base';

type ScopedReviewResult =
  | { ok: true; decision: 'approve' | 'reject'; candidateEntryId: string; targetEntryId: string; entry?: MemoryEntry }
  | { ok: false; reason: ScopedReviewFailureReason; candidateEntryId: string };

type ScopedReviewParams = (
  | { scope: 'role'; roleId: string }
  | { scope: 'project'; projectKey: string }
) & {
  candidateFilename: string;
  candidateEntryId: string;
  decision: 'approve' | 'reject';
};

async function reviewScopedCandidateInternal(params: ScopedReviewParams): Promise<ScopedReviewResult> {
  const candidatePath = params.scope === 'role'
    ? path.join(getRoleCandidatesDir(params.roleId), params.candidateFilename)
    : path.join(projectPathsByKey(params.projectKey).candidatesDir, params.candidateFilename);

  let initialRaw: string;
  try {
    initialRaw = await fs.readFile(candidatePath, 'utf-8');
  } catch {
    return { ok: false, reason: 'not-found', candidateEntryId: params.candidateEntryId };
  }

  const initialParsed = parseScopedFile(initialRaw);
  const supersedesRaw = initialParsed.fields.supersedes;
  if (!supersedesRaw) {
    return { ok: false, reason: 'not-found', candidateEntryId: params.candidateEntryId };
  }
  const supersedes = sanitizeMemoryFilename(supersedesRaw);
  const targetEntryId = params.scope === 'role'
    ? `role:${params.roleId}:${supersedes}`
    : `project:${params.projectKey}:${supersedes}`;

  return withScopedMemoryLock(targetEntryId, async () => {
    let candidateRaw: string;
    try {
      candidateRaw = await fs.readFile(candidatePath, 'utf-8');
    } catch {
      return { ok: false, reason: 'not-found', candidateEntryId: params.candidateEntryId };
    }

    const parsed = parseScopedFile(candidateRaw);
    if (normalizeStatus(parsed.fields.status) !== 'candidate') {
      return { ok: false, reason: 'not-candidate', candidateEntryId: params.candidateEntryId };
    }

    if (params.decision === 'reject') {
      const nextLines = setFrontmatterField(parsed.frontmatterLines, 'status', 'rejected');
      const rejectedRaw = serializeFrontmatterFile(nextLines, parsed.body);
      await fs.writeFile(candidatePath, rejectedRaw, 'utf-8');
      tryAppendJournal(params.candidateEntryId, candidateRaw, rejectedRaw, { actor: 'user_manual' });

      const entry = params.scope === 'project'
        ? await buildProjectCandidateResultEntry(params.projectKey, params.candidateFilename, candidatePath, rejectedRaw)
        : undefined;
      return {
        ok: true,
        decision: 'reject',
        candidateEntryId: params.candidateEntryId,
        targetEntryId,
        ...(entry ? { entry } : {}),
      };
    }

    // Approve: enforce fresh base check inside the lock before modifying original.
    const originalPath = params.scope === 'role'
      ? path.join(getRoleMemoriesDir(params.roleId), supersedes)
      : path.join(projectPathsByKey(params.projectKey).memoriesDir, supersedes);

    let currentOriginalRaw: string;
    try {
      currentOriginalRaw = await fs.readFile(originalPath, 'utf-8');
    } catch {
      return { ok: false, reason: 'stale-base', candidateEntryId: params.candidateEntryId };
    }

    const expectedBaseHash = parsed.fields.base_hash;
    if (!expectedBaseHash || computeBaseHash(currentOriginalRaw) !== expectedBaseHash) {
      return { ok: false, reason: 'stale-base', candidateEntryId: params.candidateEntryId };
    }

    const nextName = parsed.fields.name || supersedes.replace(/\.md$/, '');
    const nextDescription = parsed.fields.description || '';
    const nextBody = parsed.body;

    let updatedOriginalRaw: string;
    if (params.scope === 'role') {
      const writtenPath = await writeScopedMemory(
        { scope: 'role', roleId: params.roleId },
        { filename: supersedes, name: nextName, description: nextDescription, content: nextBody },
      );
      updatedOriginalRaw = await fs.readFile(writtenPath, 'utf-8');
    } else {
      const projectPaths = projectPathsByKey(params.projectKey);
      const origParsed = parseScopedFile(currentOriginalRaw);
      let origLines = setFrontmatterField(origParsed.frontmatterLines, 'name', singleLine(nextName));
      origLines = setFrontmatterField(origLines, 'description', singleLine(nextDescription));
      origLines = setFrontmatterField(origLines, 'status', 'active');
      updatedOriginalRaw = serializeFrontmatterFile(origLines, nextBody);
      await fs.writeFile(originalPath, updatedOriginalRaw, 'utf-8');
      await updateScopedIndex(projectPaths.indexPath, supersedes, singleLine(nextDescription));
    }

    await recordManualScopedMemorySave({
      entryId: targetEntryId,
      filePath: originalPath,
      beforeRaw: currentOriginalRaw,
      afterRaw: updatedOriginalRaw,
      onJournalError: (error) => {
        logger.warn('Approved scoped memory journal append failed (fallback marker saved)', {
          entryId: targetEntryId,
          reason: error instanceof Error ? error.message : String(error),
        });
      },
    });

    const archivedLines = setFrontmatterField(parsed.frontmatterLines, 'status', 'archived');
    const archivedCandidateRaw = serializeFrontmatterFile(archivedLines, parsed.body);
    await fs.writeFile(candidatePath, archivedCandidateRaw, 'utf-8');
    tryAppendJournal(params.candidateEntryId, candidateRaw, archivedCandidateRaw, { actor: 'user_manual' });

    const entry = params.scope === 'project'
      ? await buildProjectCandidateResultEntry(params.projectKey, params.candidateFilename, candidatePath, archivedCandidateRaw)
      : undefined;
    return {
      ok: true,
      decision: 'approve',
      candidateEntryId: params.candidateEntryId,
      targetEntryId,
      ...(entry ? { entry } : {}),
    };
  });
}

async function buildProjectCandidateResultEntry(
  projectKey: string,
  filename: string,
  filePath: string,
  raw: string,
): Promise<MemoryEntry | undefined> {
  const [stat, workspacePath] = await Promise.all([fs.stat(filePath), readProjectWorkspacePath(projectKey)]);
  return (await projectCandidateFileToEntry(projectKey, filename, raw, stat.mtimeMs, workspacePath)) ?? undefined;
}

export async function reviewRoleMemoryCandidate(input: {
  roleId: string;
  candidateId: string;
  decision: 'approve' | 'reject';
}): Promise<ScopedReviewResult> {
  const parsed = parseRoleCandidateEntryId(input.candidateId);
  if (parsed?.roleId !== input.roleId) {
    return { ok: false, reason: 'invalid-id', candidateEntryId: input.candidateId };
  }
  return reviewScopedCandidateInternal({
    scope: 'role',
    roleId: parsed.roleId,
    candidateFilename: parsed.filename,
    candidateEntryId: input.candidateId,
    decision: input.decision,
  });
}

export async function reviewMemoryEntriesWithScopedSupport(
  db: MemoryEntryDatabase,
  request: MemoryEntryBatchReviewRequest,
): Promise<MemoryEntryBatchReviewResult> {
  const ids = Array.from(new Set(request.entryIds || [])).filter(Boolean);
  const projectCandidateIds: string[] = [];
  const otherIds: string[] = [];
  const updated: MemoryEntry[] = [];
  const skipped: MemoryEntryBatchReviewResult['skipped'] = [];

  for (const id of ids) {
    if (isProjectScopedCandidateEntryId(id)) {
      projectCandidateIds.push(id);
    } else if (id.startsWith('project:')) {
      skipped.push({ entryId: id, reason: 'not-candidate' });
    } else {
      otherIds.push(id);
    }
  }

  for (const candidateId of projectCandidateIds) {
    const parsed = parseProjectCandidateEntryId(candidateId);
    if (!parsed) {
      skipped.push({ entryId: candidateId, reason: 'not-found' });
      continue;
    }
    const result = await reviewScopedCandidateInternal({
      scope: 'project',
      projectKey: parsed.projectKey,
      candidateFilename: parsed.filename,
      candidateEntryId: candidateId,
      decision: request.decision,
    });
    if (result.ok) {
      if (result.entry) updated.push(result.entry);
    } else {
      skipped.push({ entryId: candidateId, reason: result.reason });
    }
  }

  if (otherIds.length > 0) {
    const standard = await batchReviewMemoryEntries(db, { entryIds: otherIds, decision: request.decision });
    updated.push(...standard.updated);
    skipped.push(...standard.skipped);
  }

  return { updated, skipped };
}
