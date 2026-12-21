// ============================================================================
// 工具默认截图目录（N-RETENTION-SHOTS-APPDIR）
// ============================================================================
// 不给显式输出路径的截图不再写进用户工作目录（会攒一堆 Neo 从不清理的文件），
// 改落应用数据目录下按会话隔离的子目录。目录名常量在 shared/constants（单一真源）。

import * as path from 'path';
import { promises as fsp } from 'fs';
import { getUserConfigDir } from '../../config/configPaths';
import { createLogger } from '../../services/infra/logger';
import { collectReferenceText, getDeletedAncestorIds, normalizeSeparators } from '../../services/infra/retentionReferenceScan';
import { TOOL_SCREENSHOTS } from '../../../shared/constants';

const logger = createLogger('ToolScreenshotDir');

/**
 * 工具截图的候选/产物扩展名（三个写入方的形状：screenshot、screenshot_page 的
 * *.png / *.jpg，visualReview 逐页 *.jpg）。sweep（appCacheRetention）与
 * 会话删除回收（removeToolScreenshotDir）共用这一份单一真源。
 */
export const TOOL_SCREENSHOT_EXTENSIONS: readonly string[] = ['.png', '.jpg'];

/** 会话 id 只保留文件系统安全的字符；清洗后为空（含未提供）用兜底名，杜绝 `../` 逃逸。 */
function sanitizeSessionDirName(sessionId: string | undefined): string {
  if (!sessionId) return TOOL_SCREENSHOTS.NO_SESSION_DIR_NAME;
  const sanitized = sessionId.replace(/[^A-Za-z0-9_-]/g, '');
  return sanitized || TOOL_SCREENSHOTS.NO_SESSION_DIR_NAME;
}

/** 截图根目录：<getUserConfigDir()>/tool-screenshots/ */
export function getToolScreenshotsRoot(): string {
  return path.join(getUserConfigDir(), TOOL_SCREENSHOTS.DIR_NAME);
}

/** 某个会话的默认截图目录：<root>/<sanitizedSessionId>/ */
export function getToolScreenshotDir(sessionId: string | undefined): string {
  return path.join(getToolScreenshotsRoot(), sanitizeSessionDirName(sessionId));
}

// 只忽略明确指向其他托管目录的同名图。裸文件名、非标准路径仍按可能的引用保留。
export function isToolScreenshotReferenced(text: string, relativePath: string): boolean {
  const name = path.posix.basename(relativePath);
  const marker = `${TOOL_SCREENSHOTS.DIR_NAME}/`;
  const directory = relativePath.slice(0, -name.length).toLowerCase();
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
    if (text[at - 1] !== '/') return true;
    const root = text.lastIndexOf(marker, at);
    if (root < 0) return true;
    const prefix = text.slice(root + marker.length, at);
    if (!/^(?:[A-Za-z0-9_-]+\/)+$/.test(prefix) || prefix.toLowerCase() === directory) return true;
  }
  return false;
}

// 分支可能没有自己的目录，但复制的消息仍引用祖先目录中的截图。
export async function removeToolScreenshotDir(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  const dbPath = path.join(getUserConfigDir(), 'code-agent.db');
  let ancestors: string[];
  try {
    ancestors = await getDeletedAncestorIds(dbPath, sessionId);
  } catch (error) {
    logger.warn('[工具截图] ancestor lookup failed', { sessionId, error });
    return;
  }

  const targets = new Set<string>();
  for (const id of [sessionId, ...ancestors]) {
    const name = sanitizeSessionDirName(id);
    if (name === TOOL_SCREENSHOTS.NO_SESSION_DIR_NAME && id !== name) continue;
    const target = getToolScreenshotDir(id);
    try {
      if ((await fsp.lstat(target)).isDirectory()) targets.add(target);
    } catch (error) {
      if (!isNodeError(error, 'ENOENT')) logger.warn('[工具截图] directory lookup failed', { target, error });
    }
  }
  if (!targets.size) return;

  let referenceText: string;
  try {
    referenceText = await collectReferenceText(dbPath, TOOL_SCREENSHOT_EXTENSIONS, {
      excludeSessionId: sessionId,
      excludeDeletedSessions: true,
    });
  } catch (error) {
    logger.warn('[工具截图] scan failed', { sessionId, error });
    return;
  }
  for (const target of targets) {
    try {
      await deleteUnreferencedFiles(target, referenceText);
    } catch (error) {
      if (!isNodeError(error, 'ENOENT')) logger.warn('[工具截图] cleanup failed', { target, error });
    }
  }
}

/**
 * 递归删掉目录下未被引用的候选图片（symlink/目录跳过，非图片扩展名不动），
 * 然后自底向上回收空目录；仍被引用的文件留下（目录因而不空也留下）。
 */
async function deleteUnreferencedFiles(dir: string, referenceText: string): Promise<void> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await deleteUnreferencedFiles(child, referenceText);
      continue;
    }
    if (!entry.isFile()) continue; // symlink 等非常规文件不动
    if (!TOOL_SCREENSHOT_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue;
    const relativePath = normalizeSeparators(path.relative(getToolScreenshotsRoot(), child));
    if (!isToolScreenshotReferenced(referenceText, relativePath)) {
      await fsp.rm(child, { force: true });
    }
  }
  try {
    await fsp.rmdir(dir);
  } catch (error) {
    // ENOTEMPTY（还有被引用/非候选文件）、ENOENT（并发已被清）都不算事
    if (!isNodeError(error, 'ENOTEMPTY') && !isNodeError(error, 'ENOENT')) throw error;
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error as { code?: unknown }).code === code;
}
