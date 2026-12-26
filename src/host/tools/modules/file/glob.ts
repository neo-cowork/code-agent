// ============================================================================
// Glob (P0-6.3 Batch 1 — file-core: native ToolModule rewrite)
//
// 旧版: src/host/tools/file/glob.ts (legacy Tool + wrapLegacyTool)
// 改造点：
// - 4 参数签名 (args, ctx, canUseTool, onProgress)
// - inline canUseTool 闸门 + onProgress 事件
// - 走 ctx.logger
// - 行为保真：
//   * 使用 glob 库 (nodir: true)
//   * 固定 ignore 列表：node_modules / .git / dist / build / .next / coverage
//   * 结果截断到 200 条，超出部分追加 "... (N more files)"
//   * path 可选，默认 ctx.workingDir，支持 ~ 和相对路径
//   * 空结果返回 "No files matched the pattern"
// ============================================================================

import { createHash } from 'crypto';
import { glob as globLib, type GlobOptions } from 'glob';
import { Minimatch } from 'minimatch';
import * as fs from 'fs/promises';
import { readdir as readdirCb, realpathSync } from 'fs';
import type { Dirent } from 'fs';
import * as path from 'path';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
  ProgramPort,
} from '../../../protocol/tools';
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { buildSpillNotice, spillToolResultArchive, type ToolResultArchiveRef } from '../../../utils/toolResultSpill';
import { guardUnattendedInputPath, resolveInputPath } from '../../utils/resolveInputPath';
import { appDataRootDiscoveryFilter, refuseAppDataDiscovery } from '../../utils/refuseAppDataDiscovery';
import { applyPartialToOutput } from '../shell/partialResults';
import { buildExpiredChatUploadResult, filePermissionCode, isChatUploadPath, isPathMissing } from '../../file/pathUtils';
import { isDefaultWorkDirectory, isPlannedSessionWorkDirectory } from '../../../config/sessionWorkDirectory';
import { globSchema as schema } from './glob.schema';
import { ListingAudit } from './listingAudit';
import { PageCursors, pageBinding } from './pageCursors';
import { withStableSource } from './scanText';
import {
  collectForeignSlotTraversalExcludes,
  isListedPathInsideForeignSlot,
} from '../../../security/slotDataDirGuard';

const MAX_RESULTS = 200;
const MAX_LIMIT = 1000;
const MAX_GAP_PATHS = 20;
const DISCOVERY_ARCHIVE_CHAR_LIMIT = 12_000;
const NEXT_READ_HINT =
  '\n[next-read] Before Edit or overwrite Write on any search result path, call Read on that exact file first.';
const DEFAULT_IGNORE = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/coverage/**',
];
type GlobSort = 'path' | 'name' | 'mtime' | 'size';

function parsePositiveInteger(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(Math.floor(value), max));
}

function parseSort(value: unknown): GlobSort {
  return value === 'name' || value === 'mtime' || value === 'size' ? value : 'path';
}

async function readGitignorePatterns(searchPath: string, ctx: ToolContext): Promise<string[]> {
  try {
    const file = path.join(searchPath, '.gitignore');
    const content = ctx.program
      ? await withStableSource(file, ctx, ({ handle }) => handle.readFile('utf-8'))
      : await fs.readFile(file, 'utf-8');
    const patterns: string[] = [];
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('!')) continue;
      const normalized = line.replace(/^\//, '');
      if (!normalized) continue;
      if (normalized.endsWith('/')) {
        patterns.push(`${normalized}**`, `**/${normalized}**`);
      } else if (normalized.includes('/')) {
        patterns.push(normalized);
      } else {
        patterns.push(normalized, `**/${normalized}`, `**/${normalized}/**`);
      }
    }
    return patterns;
  } catch (error) {
    // Missing rules mean no rules. Failed reads must not list what the rules would hide.
    if (ctx.program && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
}

async function statSortValue(searchPath: string, relativePath: string, sort: GlobSort, program: boolean): Promise<number> {
  if (sort !== 'mtime' && sort !== 'size') return 0;
  try {
    const stats = await fs.stat(path.resolve(searchPath, relativePath));
    return sort === 'mtime' ? stats.mtimeMs : stats.size;
  } catch (error) {
    if (program && filePermissionCode(error)) throw error;
    return 0;
  }
}

async function sortMatches(matches: string[], searchPath: string, sort: GlobSort, program = false): Promise<string[]> {
  if (sort === 'mtime' || sort === 'size') {
    const withStats = await Promise.all(
      matches.map(async match => ({
        match,
        value: await statSortValue(searchPath, match, sort, program),
      })),
    );
    return withStats
      .sort((a, b) => b.value - a.value || comparePaths(a.match, b.match))
      .map(entry => entry.match);
  }
  return [...matches].sort((a, b) => {
    const left = sort === 'name' ? path.basename(a) : a;
    const right = sort === 'name' ? path.basename(b) : b;
    return left.localeCompare(right) || comparePaths(a, b);
  });
}

/** Locale collation calls some distinct names equal. Pages need one fixed order. */
function comparePaths(a: string, b: string): number {
  return a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function appendArchiveHint(output: string, archiveRef: ToolResultArchiveRef | undefined): string {
  if (!archiveRef) return output;
  return `${output}${buildSpillNotice(archiveRef)}${NEXT_READ_HINT}`;
}

/**
 * 零匹配的统一返回形状。计划中的会话产出目录（懒创建、尚未落盘）走同一形状：
 * 按空目录处理返回无匹配，不报错、也不为此建目录（与 ListDirectory 的
 * planned-empty 分支同一策略）。unreadablePaths 供真实遍历路径保留 [partial] 标记；
 * 计划目录分支没有遍历，传空数组。
 */
function buildNoMatchesResult(
  pattern: string,
  searchPath: string,
  offset: number,
  limit: number,
  unreadablePaths: string[],
  ctx: ToolContext,
): ToolResult<string> {
  const { output, partialMeta } = applyPartialToOutput(
    'No files matched the pattern',
    unreadablePaths,
  );
  return {
    ok: true,
    output,
    meta: {
      pattern,
      searchPath,
      matches: [],
      totalMatches: 0,
      returned: 0,
      offset,
      limit,
      nextOffset: null,
      truncated: false,
      ...partialMeta,
      artifact: createVirtualArtifact({
        sourceTool: schema.name,
        kind: 'search',
        sessionId: ctx.sessionId,
        name: `Glob: ${pattern}`,
        mimeType: 'text/plain',
        contentLength: output.length,
        preview: output,
        metadata: { pattern, searchPath, totalMatches: 0, returned: 0, offset, limit, nextOffset: null, truncated: false, ...partialMeta },
      }),
    },
  };
}

interface ListingRequest {
  args: Record<string, unknown>;
  pattern: string;
  searchPath: string;
  offset: number;
  limit: number;
  sort: GlobSort;
  respectGitignore: boolean;
}

const cursors = new PageCursors<{ offset: number; snapshot: string }>();

/**
 * One page of the same ordered matches a direct Glob slices. Every page lists
 * again and must reproduce the first page's snapshot, so an entry added or
 * removed between pages cannot shift others past the reader.
 */
async function pageListing(
  req: ListingRequest, ctx: ToolContext, program: ProgramPort,
  list: (traversalFs: GlobOptions['fs']) => Promise<{ matches: string[]; ignore: string[]; withheld: boolean }>,
): Promise<ToolResult<string>> {
  const { args, pattern, searchPath, limit, sort, respectGitignore } = req;
  const { cursor } = args;
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor)) {
    return { ok: false, code: 'INVALID_ARGS', error: 'Invalid cursor' };
  }
  try {
    const binding = pageBinding(ctx, ['listing', searchPath, pattern, req.offset, limit, sort, respectGitignore]);
    const resumed = cursor === undefined ? undefined : cursors.claim(binding, cursor);
    const audit = new ListingAudit(searchPath, program);
    const { matches, ignore, withheld } = await list(audit.fs);
    const files = await audit.settle(matches, pattern, ignore);
    if (withheld) audit.note('RESTRICTED');
    ctx.abortSignal.throwIfAborted();
    const paths = await sortMatches(matches.filter(match => files.has(path.resolve(searchPath, match))), searchPath, sort, true);
    const { gaps } = audit;
    const targets = paths.map(match => files.get(path.resolve(searchPath, match)) ?? match);
    // Names alone would miss a link that now leads to another file.
    const snapshot = createHash('sha256').update(JSON.stringify([searchPath, paths, targets, gaps])).digest('hex');
    if (resumed && resumed.snapshot !== snapshot) throw new Error('LISTING_CHANGED');
    const offset = resumed?.offset ?? req.offset;
    const page = paths.slice(offset, offset + limit);
    const end = offset + page.length;
    return { ok: true, output: '', page: program.page({
      root: args.path || '.', paths: page, total: paths.length,
      // Left out by rule, so never part of this listing.
      omits: ['.*', ...DEFAULT_IGNORE, ...(respectGitignore ? ['.gitignore'] : [])],
      gaps: gaps.map(gap => ({ code: gap.code, count: gap.paths.length, paths: gap.paths.slice(0, MAX_GAP_PATHS) })),
    }, {
      snapshot, total: paths.length, flaws: gaps.map(gap => gap.code),
      // Positions count from 1, like Read's lines.
      ranges: page.length ? [[offset + 1, end]] : [],
      covered: end > req.offset ? [[req.offset + 1, end]] : [],
      targets,
      ...(end < paths.length ? { next: cursors.issue(binding, { offset: end, snapshot }) } : {}),
    }) };
  } catch (err) {
    return pageListingFailure(err, ctx);
  }
}

function pageListingFailure(err: unknown, ctx: ToolContext): ToolResult<string> {
  const code = ctx.abortSignal.aborted ? 'ABORTED'
    : err instanceof Error && /^(SCAN|LISTING)_[A-Z_]+$/.test(err.message) ? err.message
      : (err as NodeJS.ErrnoException).code ?? 'FS_ERROR';
  if (code !== 'ABORTED') ctx.logger.warn('Glob page incomplete', { code });
  return { ok: false, code, error: code };
}

interface GlobPatternAnalysis {
  hasAbsoluteBranch: boolean;
  directAbsoluteTarget: string | null;
  targetBases: string[];
}

function extractBranchPrefix(row: unknown[]): { isAbsolute: boolean; prefix: string } {
  if (row.length === 0) return { isAbsolute: false, prefix: '' };
  if (row[0] === '') {
    const parts: string[] = [];
    for (let i = 1; i < row.length; i += 1) {
      const seg = row[i];
      if (typeof seg !== 'string') break;
      parts.push(seg);
    }
    return { isAbsolute: true, prefix: `/${parts.join('/')}` };
  }
  const parts: string[] = [];
  for (const seg of row) {
    if (typeof seg !== 'string') break;
    parts.push(seg);
  }
  const joined = parts.join('/');
  return { isAbsolute: Boolean(joined) && path.isAbsolute(joined), prefix: joined };
}

function analyzeGlobPattern(pattern: string, searchPath: string): GlobPatternAnalysis {
  const mm = new Minimatch(pattern);
  const branches: Array<{ isAbsolute: boolean; targetBase: string }> = [];
  const targetBases: string[] = [];
  const seenBases = new Set<string>();
  let hasAbsoluteBranch = false;

  for (const row of mm.set) {
    const { isAbsolute, prefix } = extractBranchPrefix(row as unknown[]);
    if (isAbsolute) hasAbsoluteBranch = true;
    const targetBase = isAbsolute
      ? path.resolve(prefix)
      : (prefix ? path.resolve(searchPath, prefix) : searchPath);
    branches.push({ isAbsolute, targetBase });
    if (!seenBases.has(targetBase)) {
      seenBases.add(targetBase);
      targetBases.push(targetBase);
    }
  }

  const hasParentSegment = /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(pattern);
  const directAbsoluteTarget =
    branches.length === 1 && branches[0].isAbsolute && !hasParentSegment
      ? branches[0].targetBase
      : null;

  return { hasAbsoluteBranch, directAbsoluteTarget, targetBases };
}

function uniqueGuardTargets(searchPath: string, targetBases: string[]): string[] {
  const result: string[] = [searchPath];
  const seen = new Set<string>([searchPath]);
  for (const base of targetBases) {
    if (!seen.has(base)) {
      seen.add(base);
      result.push(base);
    }
  }
  return result;
}

function collectPatternSlotExcludes(
  guardTargets: string[],
  hasAbsoluteBranch: boolean,
): { roots: string[]; ignoreGlobs: string[] } {
  const roots: string[] = [];
  const ignoreGlobs: string[] = [];
  const seenRoots = new Set<string>();
  const seenGlobs = new Set<string>();

  for (const target of guardTargets) {
    const excludes = collectForeignSlotTraversalExcludes(target);
    for (const root of excludes.roots) {
      if (!seenRoots.has(root)) {
        seenRoots.add(root);
        roots.push(root);
      }
    }
    for (const globPattern of excludes.ignoreGlobs) {
      if (!seenGlobs.has(globPattern)) {
        seenGlobs.add(globPattern);
        ignoreGlobs.push(globPattern);
      }
    }
  }

  if (hasAbsoluteBranch) {
    for (const root of roots) {
      const posixRoot = root.split(path.sep).join('/');
      for (const absGlob of [posixRoot, `${posixRoot}/**`]) {
        if (!seenGlobs.has(absGlob)) {
          seenGlobs.add(absGlob);
          ignoreGlobs.push(absGlob);
        }
      }
    }
  }

  return { roots, ignoreGlobs };
}

function resolveAppDataRootFilter(
  guardTargets: string[],
): ((candidatePath: string) => boolean) | null {
  for (const target of guardTargets) {
    const filter = appDataRootDiscoveryFilter(target, { includeSelf: true });
    if (filter) return filter;
  }
  return null;
}

function canonicalIfExists(targetPath: string): string | null {
  try {
    return realpathSync.native(targetPath);
  } catch {
    return null;
  }
}

/** Cache directory identity, not just symlinks seen while enumerating entries.
 * Glob can resolve a literal directory after a wildcard without reading its parent.
 * The app-data predicate is used once per result-bearing directory and on leaf links only.
 */
function filterDiscoveryMatches(
  searchPath: string, matches: string[], leafLinks: Set<string>, knownSlotRoots: string[],
): string[] {
  if (matches.length === 0) return matches;
  const isAppDataRootEntry = appDataRootDiscoveryFilter();
  const { roots: homeSlotRoots } = collectForeignSlotTraversalExcludes(path.parse(searchPath).root);
  const roots = [...new Set([...knownSlotRoots, ...homeSlotRoots])];
  const blockedDirs = new Map<string, boolean>();
  return matches.filter(match => {
    const resolved = path.resolve(searchPath, match);
    const dir = path.dirname(resolved);
    let blocked = blockedDirs.get(dir);
    if (blocked === undefined) {
      const canonical = canonicalIfExists(dir);
      blocked = !canonical
        || isListedPathInsideForeignSlot(dir, roots)
        || isListedPathInsideForeignSlot(canonical, roots)
        || isAppDataRootEntry?.(canonical) === true;
      blockedDirs.set(dir, blocked);
    }
    if (blocked) return false;
    if (!leafLinks.has(resolved)) return true;
    const canonical = canonicalIfExists(resolved);
    return canonical !== null
      && !isListedPathInsideForeignSlot(canonical, roots)
      && !isAppDataRootEntry?.(canonical);
  });
}

class GlobHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    const pattern = args.pattern;
    if (typeof pattern !== 'string' || !pattern) {
      return {
        ok: false,
        error: 'pattern is required and must be a string',
        code: 'INVALID_ARGS',
      };
    }

    const requestedPath = args.path as string | undefined;
    const noWorkingFolder = guardUnattendedInputPath(requestedPath, ctx);
    if (noWorkingFolder) return noWorkingFolder;
    const inputPath = requestedPath || ctx.workingDir;
    const offset = parsePositiveInteger(args.offset, 0, Number.MAX_SAFE_INTEGER);
    const limit = parsePositiveInteger(args.limit, MAX_RESULTS, MAX_LIMIT) || MAX_RESULTS;
    const sort = parseSort(args.sort);
    const respectGitignore = args.respect_gitignore !== false;

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) {
      return {
        ok: false,
        error: `permission denied: ${permit.reason}`,
        code: 'PERMISSION_DENIED',
      };
    }
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }

    const searchPath = resolveInputPath(inputPath, ctx.workingDir);
    const refused = refuseAppDataDiscovery(searchPath, ctx.logger);
    if (refused) return refused;
    const patternAnalysis = analyzeGlobPattern(pattern, searchPath);
    if (patternAnalysis.directAbsoluteTarget) {
      const refusedTarget = refuseAppDataDiscovery(
        patternAnalysis.directAbsoluteTarget,
        ctx.logger,
        { literalOnly: true },
      );
      if (refusedTarget) return refusedTarget;
    }
    // Ignore rules shape the listing, so a link must not bring them in from elsewhere.
    if (ctx.program && !(ctx.program.allows(searchPath)
        && (!respectGitignore || ctx.program.allows(path.join(searchPath, '.gitignore'))))) {
      return { ok: false, code: 'RUN_WORKSPACE_BOUNDARY', error: 'RUN_WORKSPACE_BOUNDARY' };
    }
    if (isChatUploadPath(searchPath)) {
      try {
        await fs.access(searchPath);
      } catch (err) {
        if (ctx.program && filePermissionCode(err)) return pageListingFailure(err, ctx);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return buildExpiredChatUploadResult(searchPath);
      }
    }
    const listing = { args, pattern, searchPath, offset, limit, sort, respectGitignore };
    const guardTargets = uniqueGuardTargets(searchPath, patternAnalysis.targetBases);
    const slotExcludes = collectPatternSlotExcludes(guardTargets, patternAnalysis.hasAbsoluteBranch);
    const baseAppDataRootFilter = ctx.program ? resolveAppDataRootFilter(guardTargets) : null;

    onProgress?.({ stage: 'starting', detail: `glob ${pattern}` });

    // 搜索路径不存在时在进 glob 前拦下（glob 库会吞掉缺失 cwd 的 readdir 错误、静默
    // 返回空，两条路都没有诚实的「路径不存在」信号）：计划中的会话产出目录（任务_/Task_
    // 形状，懒创建、尚未落盘）与尚未落盘的默认工作根本身（懒创建，新数据目录上首轮
    // 之前不存在）在相对 pattern 下按空目录处理，返回与零匹配相同的形状，不建目录、
    // 不跑引擎；含绝对路径分支的 pattern（含花括号中的绝对分支）继续按绝对目标搜索、
    // 同样绝不建目录。程序调用（ctx.program）保持既有行为。其余缺失路径报 ENOENT，
    // 让界面说「找不到」，而不是落成「被占用/没权限」的 FS_ERROR。
    let searchPathMissing = false;
    let missing: boolean;
    try {
      missing = await isPathMissing(searchPath, ctx.program !== undefined);
    } catch (err) {
      return pageListingFailure(err, ctx);
    }
    if (missing) {
      const isWorkRoot = isDefaultWorkDirectory(searchPath);
      if (isWorkRoot || isPlannedSessionWorkDirectory(searchPath)) {
        if (ctx.program || !patternAnalysis.hasAbsoluteBranch) {
          onProgress?.({ stage: 'completing', percent: 100 });
          ctx.logger.info(`Glob done (planned empty ${isWorkRoot ? 'default work root' : 'session work directory'})`, { pattern, searchPath });
          if (ctx.program) return pageListing(listing, ctx, ctx.program, async () => ({ matches: [], ignore: [], withheld: false }));
          return buildNoMatchesResult(pattern, searchPath, offset, limit, [], ctx);
        }
        searchPathMissing = true;
      } else {
        return { ok: false, error: `Path not found: ${searchPath}`, code: 'ENOENT' };
      }
    }

    const leafLinks = new Set<string>();
    const list = async (traversalFs: GlobOptions['fs']) => {
      const ignore = [
        ...(respectGitignore && !searchPathMissing
          ? [...DEFAULT_IGNORE, ...await readGitignorePatterns(searchPath, ctx)]
          : DEFAULT_IGNORE),
        ...slotExcludes.ignoreGlobs,
      ];
      const found = await globLib(pattern, {
        cwd: searchPath,
        nodir: true,
        ignore,
        fs: traversalFs,
        ...(ctx.program ? { signal: ctx.abortSignal } : {}),
      });
      const matches = ctx.program ? found.filter((match) => {
        const resolvedMatch = path.resolve(searchPath, match);
        return !isListedPathInsideForeignSlot(resolvedMatch, slotExcludes.roots)
          && !baseAppDataRootFilter?.(resolvedMatch);
      }) : filterDiscoveryMatches(searchPath, found, leafLinks, slotExcludes.roots);
      return { matches, ignore, withheld: slotExcludes.roots.length > 0 || matches.length < found.length };
    };
    if (ctx.program) {
      const result = await pageListing(listing, ctx, ctx.program, list);
      if (result.ok) onProgress?.({ stage: 'completing', percent: 100 });
      return result;
    }

    try {
      // N-SEARCH-PARTIAL-RESULTS：glob（内部 path-scurry）会吞掉 readdir 错误并静默
      // 跳过不可读目录。注入一个 fs shim：失败瞬间记下路径+错误码后原样重抛，
      // walk 行为不变，但我们拿到了「结果不完整」的诚实标记。
      // Track leaf links without an extra stat per match. Exact matches can use
      // lstat without a readdir, so record symlinks from both entry points.
      const unreadablePaths: string[] = [];
      const seenUnreadable = new Set<string>();
      const { matches } = await list({
        promises: {
          lstat: async (target) => {
            const stat = await fs.lstat(target);
            if (stat.isSymbolicLink()) leafLinks.add(path.resolve(target));
            return stat;
          },
        },
        readdir: (
          dirPath: string,
          options: { withFileTypes: true },
          cb: (er: NodeJS.ErrnoException | null, entries?: Dirent[]) => void,
        ) => {
          readdirCb(dirPath, options, (er, entries) => {
            for (const entry of entries ?? []) {
              if (entry.isSymbolicLink()) leafLinks.add(path.resolve(dirPath, entry.name));
            }
            const code = filePermissionCode(er);
            if (code && !seenUnreadable.has(dirPath)) {
              seenUnreadable.add(dirPath);
              unreadablePaths.push(`${dirPath}: ${code}`);
            }
            cb(er, entries);
          });
        },
      });
      const sortedMatches = await sortMatches(matches, searchPath, sort);

      if (sortedMatches.length === 0) {
        onProgress?.({ stage: 'completing', percent: 100 });
        return buildNoMatchesResult(pattern, searchPath, offset, limit, unreadablePaths, ctx);
      }

      const sliced = sortedMatches.slice(offset, offset + limit);
      const nextOffset = offset + sliced.length < sortedMatches.length ? offset + sliced.length : null;
      let result = sliced.join('\n') || '(empty page)';
      result += `\n\nnextOffset: ${nextOffset === null ? 'null' : nextOffset}`;
      const fullOutput = sortedMatches.join('\n');
      const archive = (nextOffset !== null || fullOutput.length > DISCOVERY_ARCHIVE_CHAR_LIMIT)
        ? spillToolResultArchive({
            content: fullOutput,
            toolName: schema.name,
            sessionId: ctx.sessionId,
            toolCallId: ctx.currentToolCallId,
            reason: 'discovery-full-results',
          })
        : null;
      result = appendArchiveHint(result, archive?.archiveRef);
      const { output: finalResult, partialMeta } = applyPartialToOutput(result, unreadablePaths);

      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('Glob done', {
        pattern,
        searchPath,
        total: sortedMatches.length,
        returned: sliced.length,
      });
      return {
        ok: true,
        output: finalResult,
        meta: {
          pattern,
          searchPath,
          offset,
          limit,
          sort,
          respectGitignore,
          matches: sliced,
          totalMatches: sortedMatches.length,
          returned: sliced.length,
          nextOffset,
          truncated: nextOffset !== null,
          ...(archive ? { archiveRef: archive.archiveRef } : {}),
          ...partialMeta,
          artifact: createVirtualArtifact({
            sourceTool: schema.name,
            kind: 'search',
            sessionId: ctx.sessionId,
            name: `Glob: ${pattern}`,
            mimeType: 'text/plain',
            contentLength: finalResult.length,
            preview: finalResult.slice(0, 500),
            metadata: {
              pattern,
              searchPath,
              totalMatches: sortedMatches.length,
              returned: sliced.length,
              offset,
              limit,
              nextOffset,
              truncated: nextOffset !== null,
              ...(archive ? { archiveRef: archive.archiveRef } : {}),
              ...partialMeta,
            },
          }),
        },
      };
    } catch (err) {
      // ENOENT（stat 已过、遍历前目录被删等竞态）也是「路径不存在」，归 ENOENT 让界面
      // 说「找不到」；FS_ERROR 只留给真正的读写失败。
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ok: false, error: `Path not found: ${searchPath}`, code: 'ENOENT' };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: message || 'Failed to search files',
        code: 'FS_ERROR',
      };
    }
  }
}

export const globModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new GlobHandler();
  },
};
