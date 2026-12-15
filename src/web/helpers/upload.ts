// ============================================================================
// File Upload Handling — temp upload, screenshot serving, workspace file access
// ============================================================================

import os from 'os';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import type BetterSqlite3 from 'better-sqlite3';
import { createLogger } from '../../host/services/infra/logger';
import { getUserDataPath } from '../../host/platform/appPaths';
import { getDefaultWorkDirectoryPaths, getHomeDir, getLegacyDefaultWorkDirectory } from '../../host/config/configPaths';
import { MANAGED_BROWSER_ARTIFACT_DIR } from '../../host/services/infra/browser/managedBrowserHelpers';
import { resolveNativeDesktopCandidateRoots } from '../../host/services/desktop/nativeDesktopService';
import { PRESENTATION_PREVIEW_CACHE_DIRNAME } from '../../host/tools/media/ppt/constants';
import { PREVIEW_FORMAT_CACHE_DIRNAME } from '../../host/ipc/previewFormatCacheName';
import {
  CHAT_UPLOAD_REAP_DELAY_MS,
  CHAT_UPLOAD_RETENTION_DAYS,
  CHAT_UPLOAD_SUBDIR_NAME,
  MAX_FOLDER_BATCH_BODY_SIZE,
} from '../../shared/constants/chatUploads';

import { TOOL_SCREENSHOTS } from '../../shared/constants/storage';
import { MAX_UPLOAD_DISCARD_PATHS } from '../../shared/constants/uploadDiscard';

const logger = createLogger('UploadReaper');

export const MAX_UPLOAD_SIZE = 50 * 1024 * 1024;
export const UPLOAD_ROOT_DIR = path.join(getUserDataPath(), CHAT_UPLOAD_SUBDIR_NAME);
const UPLOAD_RETENTION_MS = CHAT_UPLOAD_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function ensureUploadRootDir(): void {
  fs.mkdirSync(UPLOAD_ROOT_DIR, { recursive: true });
}

const UPLOAD_DIR_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_DIR_NAME_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** 一次流式扫描收集所有被消息/排队消息引用的上传 uuid（不按目录逐个全表扫描）。 */
function collectReferencedUploadIds(db: BetterSqlite3.Database, candidates: ReadonlySet<string>): Set<string> {
  const referenced = new Set<string>();
  const collect = (row: Record<string, unknown>) => {
    for (const value of Object.values(row)) {
      if (typeof value !== 'string') continue;
      for (const match of value.matchAll(UPLOAD_DIR_NAME_GLOBAL_RE)) {
        const id = match[0].toLowerCase();
        if (candidates.has(id)) referenced.add(id);
      }
    }
  };
  const marker = `%${CHAT_UPLOAD_SUBDIR_NAME}%`;
  for (const row of db.prepare(
    `SELECT content, tool_calls, tool_results, attachments, metadata FROM messages
       WHERE content LIKE @m OR tool_calls LIKE @m OR tool_results LIKE @m OR attachments LIKE @m OR metadata LIKE @m`,
  ).iterate({ m: marker })) collect(row as Record<string, unknown>);
  for (const row of db.prepare('SELECT envelope_json FROM queued_inputs WHERE envelope_json LIKE ?')
    .iterate(marker)) collect(row as Record<string, unknown>);
  return referenced;
}

/** Discard only unreferenced UUID upload directories; never follow caller-supplied symlinks. */
export function handleDiscardUpload(req: Request, res: Response, db: BetterSqlite3.Database | null): void {
  const paths: unknown = (req.body as { paths?: unknown } | undefined)?.paths;
  if (!Array.isArray(paths) || paths.length > MAX_UPLOAD_DISCARD_PATHS) {
    res.status(400).json({ error: 'INVALID_UPLOAD_DISCARD_PATHS' });
    return;
  }
  const candidates = new Map<string, { directory: string; filePath: string }>();
  const ignore = (reason: string, filePath: unknown) => logger.warn('POST /api/upload/discard ignored', { reason, path: filePath });
  for (const filePath of paths) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
      ignore('not-absolute-path', filePath);
      continue;
    }
    if (filePath.split(/[\\/]/).includes('..')) {
      ignore('traversal', filePath);
      continue;
    }
    const resolved = path.resolve(filePath);
    const relative = path.relative(UPLOAD_ROOT_DIR, resolved);
    if (!relative || !isPathWithinBase(resolved, UPLOAD_ROOT_DIR)) {
      ignore('outside-upload-root', filePath);
      continue;
    }
    const id = relative.split(path.sep)[0];
    if (!UPLOAD_DIR_NAME_RE.test(id)) {
      ignore('non-uuid-directory', filePath);
      continue;
    }
    const directory = path.join(UPLOAD_ROOT_DIR, id);
    try {
      if (fs.existsSync(directory)) {
        const stats = fs.lstatSync(directory);
        if (!stats.isDirectory() || stats.isSymbolicLink()
          || !isPathWithinBase(fs.realpathSync(directory), fs.realpathSync(UPLOAD_ROOT_DIR))
          || (fs.existsSync(resolved) && !isPathWithinBase(fs.realpathSync(resolved), fs.realpathSync(directory)))) {
          ignore('symlink-or-non-directory', filePath);
          continue;
        }
      }
      candidates.set(id.toLowerCase(), { directory, filePath });
    } catch (error) {
      logger.warn('POST /api/upload/discard ignored', { reason: 'path-check-failed', path: filePath, error });
    }
  }
  try {
    // Keep all uploads if the reference scan is unavailable or fails.
    if (!db) {
      for (const { filePath } of candidates.values()) ignore('database-unavailable', filePath);
    } else {
      const referenced = collectReferencedUploadIds(db, new Set(candidates.keys()));
      for (const [id, { directory, filePath }] of candidates) {
        if (referenced.has(id)) {
          ignore('referenced-uuid', filePath);
          continue;
        }
        try {
          fs.rmSync(directory, { recursive: true, force: true });
          logger.info('POST /api/upload/discard removed', { id, path: filePath });
        } catch (error) {
          logger.warn('POST /api/upload/discard ignored', { reason: 'remove-failed', path: filePath, error });
        }
      }
    }
  } catch (error) {
    logger.warn('POST /api/upload/discard ignored', { reason: 'reference-scan-failed', error });
  }
  res.json({ success: true });
}

/** 启动回收：只删「超过保留期」且「未被任何会话消息/排队消息引用」的上传子目录。库不可用 → 一律不删。 */
function reapExpiredUploadDirs(db: BetterSqlite3.Database | null): void {
  try {
    if (!fs.existsSync(UPLOAD_ROOT_DIR)) return;
    const cutoffMs = Date.now() - UPLOAD_RETENTION_MS;
    const expired = new Map<string, string>();
    for (const entry of fs.readdirSync(UPLOAD_ROOT_DIR)) {
      try {
        if (!UPLOAD_DIR_NAME_RE.test(entry)) continue;
        const entryPath = path.join(UPLOAD_ROOT_DIR, entry);
        const stats = fs.lstatSync(entryPath);
        if (stats.isDirectory() && stats.mtimeMs < cutoffMs) expired.set(entry.toLowerCase(), entryPath);
      } catch (error) {
        logger.warn('Upload reaper skipped entry', { entry, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (expired.size === 0) return;
    if (!db) {
      logger.warn('Upload reaper skipped: database unavailable, keeping all chat uploads');
      return;
    }
    const referenced = collectReferencedUploadIds(db, new Set(expired.keys()));
    for (const [id, entryPath] of expired) {
      if (referenced.has(id)) continue;
      try {
        fs.rmSync(entryPath, { recursive: true, force: true });
      } catch (error) {
        logger.warn('Upload reaper failed to remove entry', { id, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch (error) {
    logger.warn('Upload reaper failed', { reason: error instanceof Error ? error.message : String(error) });
  }
}

/** 延迟到 HTTP 就绪之后再回收，避免扫库拖慢启动。 */
export function scheduleExpiredUploadReap(db: BetterSqlite3.Database | null): void {
  setTimeout(() => reapExpiredUploadDirs(db), CHAT_UPLOAD_REAP_DELAY_MS).unref();
}

const MAX_UPLOAD_SEGMENT_BYTES = 200;

function truncateUtf8(value: string, maxBytes: number): string {
  let result = '';
  let bytes = 0;
  for (const character of value) {
    bytes += Buffer.byteLength(character, 'utf8');
    if (bytes > maxBytes) break;
    result += character;
  }
  return result;
}

function sanitizePathSegment(segment: string): string {
  const cleaned = segment
    .replace(/\.\.+/g, '.')
    .replace(/[^\p{L}\p{M}\p{N}._-]/gu, '_')
    .replace(/^_+|_+$/g, '') || 'file';
  if (Buffer.byteLength(cleaned, 'utf8') <= MAX_UPLOAD_SEGMENT_BYTES) return cleaned;

  // Reserve the extension, but bound even an unusually long extension itself.
  const extension = truncateUtf8(path.extname(cleaned), MAX_UPLOAD_SEGMENT_BYTES - 4);
  const stem = cleaned.slice(0, cleaned.length - path.extname(cleaned).length);
  return truncateUtf8(stem, MAX_UPLOAD_SEGMENT_BYTES - Buffer.byteLength(extension, 'utf8')) + extension;
}

function sanitizeRelativePath(relativePath?: string): string[] {
  if (!relativePath) return [];
  return relativePath
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .map(sanitizePathSegment);
}

async function readRequestBuffer(req: Request, maxSize: number, destroyOnLimit = true): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxSize) {
        reject(new Error(`File exceeds ${Math.floor(maxSize / (1024 * 1024))}MB limit`));
        chunks.length = 0;
        if (destroyOnLimit) req.destroy();
        return;
      }
      if (total <= maxSize) chunks.push(chunk);
    });

    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('Upload aborted')));
  });
}

function parseMultipartParts(body: Buffer, boundary: string): {
  files: Array<{ fieldName: string; filename: string; data: Buffer }>;
  fields: Record<string, string>;
} {
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSeparator = Buffer.from('\r\n\r\n');
  const fields: Record<string, string> = {};
  const files: Array<{ fieldName: string; filename: string; data: Buffer }> = [];
  let cursor = body.indexOf(delimiter);

  while (cursor !== -1) {
    cursor += delimiter.length;
    if (body.slice(cursor, cursor + 2).equals(Buffer.from('--'))) break;
    if (body.slice(cursor, cursor + 2).equals(Buffer.from('\r\n'))) cursor += 2;

    const nextBoundary = body.indexOf(delimiter, cursor);
    if (nextBoundary === -1) break;

    const part = body.slice(cursor, nextBoundary - 2);
    const headerEnd = part.indexOf(headerSeparator);
    if (headerEnd === -1) {
      cursor = nextBoundary;
      continue;
    }

    const rawHeaders = part.slice(0, headerEnd).toString('utf8');
    const content = part.slice(headerEnd + headerSeparator.length);
    const disposition = rawHeaders
      .split('\r\n')
      .find((line) => line.toLowerCase().startsWith('content-disposition:'));

    if (!disposition) {
      cursor = nextBoundary;
      continue;
    }

    const nameMatch = disposition.match(/name="([^"]+)"/i);
    const filenameMatch = disposition.match(/filename="([^"]*)"/i);
    const fieldName = nameMatch?.[1];
    if (!fieldName) {
      cursor = nextBoundary;
      continue;
    }

    if (filenameMatch) {
      files.push({ fieldName, filename: filenameMatch[1], data: content });
    } else {
      fields[fieldName] = content.toString('utf8');
    }

    cursor = nextBoundary;
  }

  return { files, fields };
}

function parseMultipartUpload(body: Buffer, boundary: string) {
  const { files, fields } = parseMultipartParts(body, boundary);
  const filePart = files.at(-1);
  if (!filePart) {
    throw new Error('Missing file field');
  }

  return { ...filePart, fields };
}

export async function handleTempUpload(req: Request, res: Response): Promise<void> {
  const contentType = req.header('content-type') || '';
  const boundaryMatch = contentType.match(/boundary=([^;]+)/i);
  if (!contentType.toLowerCase().startsWith('multipart/form-data') || !boundaryMatch) {
    res.status(400).json({ error: 'Expected multipart/form-data' });
    return;
  }

  const body = await readRequestBuffer(req, MAX_UPLOAD_SIZE);
  const boundary = boundaryMatch[1].trim().replace(/^"|"$/g, '');
  const { filename, data, fields } = parseMultipartUpload(body, boundary);
  const relativeSegments = sanitizeRelativePath(fields.relativePath);
  const safeFileName = sanitizePathSegment(path.basename(filename));
  const safeSegments = relativeSegments.length > 0
    ? [...relativeSegments.slice(0, -1), sanitizePathSegment(relativeSegments[relativeSegments.length - 1])]
    : [safeFileName];
  const uploadDir = path.join(UPLOAD_ROOT_DIR, randomUUID());
  const destinationPath = path.join(uploadDir, ...safeSegments);
  const resolvedUploadDir = path.resolve(uploadDir);
  const resolvedDestination = path.resolve(destinationPath);

  if (!resolvedDestination.startsWith(`${resolvedUploadDir}${path.sep}`)) {
    res.status(400).json({ error: 'Invalid upload path' });
    return;
  }

  fs.mkdirSync(path.dirname(resolvedDestination), { recursive: true });
  fs.writeFileSync(resolvedDestination, data);
  logger.info('handleTempUpload stored', { path: resolvedDestination });
  res.json({ path: resolvedDestination });
}

/** Each fileN part is paired with relativePathN; validate everything before writing. */
export async function handleTempBatchUpload(req: Request, res: Response): Promise<void> {
  const contentType = req.header('content-type') || '';
  const boundaryMatch = contentType.match(/boundary=([^;]+)/i);
  if (!contentType.toLowerCase().startsWith('multipart/form-data') || !boundaryMatch) {
    res.status(400).json({ error: 'Expected multipart/form-data' });
    return;
  }
  if (Number(req.header('content-length')) > MAX_FOLDER_BATCH_BODY_SIZE) {
    req.resume();
    throw new Error('File exceeds 200MB limit');
  }
  const body = await readRequestBuffer(req, MAX_FOLDER_BATCH_BODY_SIZE, false);
  const { files, fields } = parseMultipartParts(body, boundaryMatch[1].trim().replace(/^"|"$/g, ''));
  if (!files.length) throw new Error('Missing file field');
  const root = path.join(UPLOAD_ROOT_DIR, randomUUID());
  const destinations = new Set<string>();
  const uploads = files.map(({ fieldName, data }) => {
    if (data.length > MAX_UPLOAD_SIZE) throw new Error('File exceeds 50MB limit');
    const index = /^file(\d+)$/.exec(fieldName)?.[1];
    const relativePath = index === undefined ? undefined : fields[`relativePath${index}`];
    if (!relativePath || /^(?:[\\/]|[A-Za-z]:)/.test(relativePath)
      || relativePath.split(/[\\/]+/).some((segment) => segment.trim() === '..')) {
      throw new Error('Invalid upload path');
    }
    const segments = sanitizeRelativePath(relativePath);
    const destination = path.resolve(root, ...segments);
    if (!destination.startsWith(`${root}${path.sep}`) || destinations.has(destination)) {
      throw new Error('Invalid upload path');
    }
    destinations.add(destination);
    return { relativePath, path: destination, data };
  });
  try {
    for (const upload of uploads) {
      fs.mkdirSync(path.dirname(upload.path), { recursive: true });
      fs.writeFileSync(upload.path, upload.data);
    }
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
  res.json({ root, files: uploads.map(({ relativePath, path: filePath }) => ({ relativePath, path: filePath })) });
}

// ── Screenshot proxy (serves local screenshot files via HTTP) ──────────────
export interface ScreenshotAccessScope {
  /** Persisted sessions bound to a project directory. Only their artifact subtree is eligible. */
  sessionWorkingDirectories?: readonly string[];
}

function isBoundSessionArtifactPath(
  targetPath: string,
  workingDirectories: readonly string[],
): boolean {
  for (const workingDirectory of workingDirectories) {
    if (!workingDirectory?.trim()) continue;
    const artifactRoot = path.resolve(workingDirectory, '.code-agent', 'artifacts');
    if (!isPathWithinBase(targetPath, artifactRoot)) continue;
    try {
      // Lexical containment blocks ../; realpath containment also blocks an artifact-dir symlink
      // or a symlinked file escaping the bound session's artifact subtree.
      const realArtifactRoot = fs.realpathSync(artifactRoot);
      const realTarget = fs.realpathSync(targetPath);
      if (isPathWithinBase(realTarget, realArtifactRoot)) return true;
    } catch {
      // Missing roots/files are handled as denied here; the route must fail closed.
    }
  }
  return false;
}

function resolveScreenshotPath(filePath: string): string {
  return path.resolve(filePath.startsWith('~/') ? path.join(getHomeDir(), filePath.slice(2)) : filePath);
}

export function isManagedToolScreenshotPath(filePath: string): boolean {
  return isPathWithinBase(resolveScreenshotPath(filePath), path.join(getUserDataPath(), TOOL_SCREENSHOTS.DIR_NAME));
}

function resolveManagedToolScreenshot(target: string, userData: string): string | undefined {
  try {
    const realRoot = path.join(fs.realpathSync(userData), TOOL_SCREENSHOTS.DIR_NAME);
    const realTarget = fs.realpathSync(target);
    if (isPathWithinBase(realTarget, realRoot) && fs.statSync(realTarget).isFile()) return realTarget;
  } catch {
    // Missing or unreadable paths are denied.
  }
  return undefined;
}

function isDefaultWorkScreenshot(target: string): boolean {
  const [root, physical] = getDefaultWorkDirectoryPaths();
  if (isPathWithinBase(target, root)) return true;
  return Boolean(physical && isSessionWorkspaceFileAllowed(target, [physical]));
}

export function handleScreenshot(
  req: Request,
  res: Response,
  accessScope: ScreenshotAccessScope = {},
): void {
  const filePath = Array.isArray(req.query.path) ? req.query.path[0] : req.query.path;

  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    res.status(400).json({ error: 'Missing path query parameter' });
    return;
  }

  const resolved = resolveScreenshotPath(filePath);

  // Security: only serve image files from known screenshot directories.
  // 托管浏览器截图、appshots 用运行时真实目录做精确前缀判断（跨平台、零硬编码、防目录穿越），
  // 与各自服务同源（getUserDataPath + 子目录）。
  // native-desktop 截图分布在多个候选 root，清单与采集服务同源
  // （resolveNativeDesktopCandidateRoots），同样做锚定前缀匹配——子串匹配会放行
  // /tmp/x/native-desktop/screenshots/ 这类伪装路径。normalize 分隔符兼容 Windows。
  const userData = getUserDataPath();
  const normalized = resolved.replace(/\\/g, '/');
  const nativeDesktopPrefixes = resolveNativeDesktopCandidateRoots()
    .map((root) => `${path.join(root, 'native-desktop').replace(/\\/g, '/').replace(/\/+$/, '')}/`);
  // pptx 逐页预览截图缓存在 <userData>/cache/presentation-page-previews/（host 侧
  // buildPresentationPagePreview 的同源目录），不放行会让资料库 pptx 预览整页裂图。
  // <userData>/work/ 是 agent 工作目录（生成图片等产物落这里），不放行则产物缩略图
  // 渲染为灰底问号裂图（2026-08-04 C.12：真实存在的 png 被 403）。
  const isToolScreenshotPath = isManagedToolScreenshotPath(resolved);
  const servedPath = isToolScreenshotPath ? resolveManagedToolScreenshot(resolved, userData) : resolved;
  const isScreenshotDir = isToolScreenshotPath ? Boolean(servedPath) : isPathWithinBase(resolved, path.join(userData, MANAGED_BROWSER_ARTIFACT_DIR))
    || isPathWithinBase(resolved, path.join(userData, 'appshots'))
    || isPathWithinBase(resolved, UPLOAD_ROOT_DIR)
    || isPathWithinBase(resolved, path.join(userData, 'cache', PRESENTATION_PREVIEW_CACHE_DIRNAME))
    || isPathWithinBase(resolved, path.join(userData, 'cache', PREVIEW_FORMAT_CACHE_DIRNAME))
    || isDefaultWorkScreenshot(resolved)
    || isPathWithinBase(resolved, getLegacyDefaultWorkDirectory(userData))
    || isBoundSessionArtifactPath(resolved, accessScope.sessionWorkingDirectories ?? [])
    || nativeDesktopPrefixes.some((prefix) => normalized.startsWith(prefix));
  const imageExt = /\.(jpg|jpeg|png|webp|gif)$/i;
  const isImageExt = imageExt.test(resolved) && Boolean(servedPath && imageExt.test(servedPath));

  if (!isScreenshotDir || !isImageExt || !servedPath) {
    res.status(403).json({ error: 'Access denied: not a screenshot path' });
    return;
  }

  if (!fs.existsSync(servedPath)) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const ext = path.extname(servedPath).toLowerCase().replace('.', '');
  const mimeMap: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    webp: 'image/webp', gif: 'image/gif',
  };
  res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  fs.createReadStream(servedPath).pipe(res);
}

// ── Workspace file retrieval helpers ──────────────────────────────────────
function isPathWithinBase(targetPath: string, basePath: string): boolean {
  const relativePath = path.relative(basePath, targetPath);
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath));
}

// 会话工作目录下可整目录放行的只有 artifact 子树（产物预览要 html/css/js，同
// handleScreenshot 的 isBoundSessionArtifactPath 口径）；其余位置只放行可内联预览的
// 媒体/文档扩展名（N-ATTACH-PREVIEW-403 的会话附件场景；ai-review PR#2030 收窄）。
const SESSION_FILE_ALLOWED_EXT = /\.(jpe?g|png|gif|webp|svg|mp3|wav|ogg|m4a|flac|mp4|webm|mov|m4v|pdf|txt|md|json|csv)$/i;

function isSessionWorkspaceFileAllowed(
  targetPath: string,
  sessionWorkingDirectories: readonly string[],
): boolean {
  for (const workingDirectory of sessionWorkingDirectories) {
    if (!workingDirectory?.trim()) continue;
    const root = path.resolve(workingDirectory);
    // 过宽的根不放行：会话绑了家目录/盘根就能读 ~/.ssh、~/.code-agent 里的密钥。
    if (root === os.homedir() || root === path.parse(root).root) continue;
    if (!isPathWithinBase(targetPath, root)) continue;
    if (!SESSION_FILE_ALLOWED_EXT.test(targetPath)) continue;
    try {
      // 词法包含挡 ../；realpath 再挡符号链接逃逸。失败一律拒（fail closed），
      // 缺失文件表现为 403，由前端「无法预览」兜底承接。
      if (isPathWithinBase(fs.realpathSync(targetPath), fs.realpathSync(root))) return true;
    } catch {
      // fail closed
    }
  }
  return false;
}

function isWorkspaceFileAllowed(
  targetPath: string,
  sessionWorkingDirectories: readonly string[] = [],
): boolean {
  // 基线根（cwd / tmpdir）维持原样；agent 默认工作目录与绑定会话工作目录走同一套
  // 收窄规则：artifact 子树不限类型，其余位置只放行媒体/文档扩展名 + realpath 双锚
  // （ai-review PR#2030：默认工作目录不限类型直放会读到 <workDir>/.env 这类凭据）。
  const allowedRoots = [
    path.resolve(process.cwd()),
    path.resolve(os.tmpdir()),
    UPLOAD_ROOT_DIR,
  ];
  if (allowedRoots.some((root) => isPathWithinBase(targetPath, root))) return true;
  const workDirectories = [
    ...getDefaultWorkDirectoryPaths(),
    getLegacyDefaultWorkDirectory(getUserDataPath()),
    ...sessionWorkingDirectories,
  ];
  if (isBoundSessionArtifactPath(targetPath, workDirectories)) return true;
  return isSessionWorkspaceFileAllowed(targetPath, workDirectories);
}

function getContentType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.pdf':
      return 'application/pdf';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.html':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.ts':
      return 'text/plain; charset=utf-8';
    case '.md':
      return 'text/markdown; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export { isWorkspaceFileAllowed, getContentType };
