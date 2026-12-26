import { pipeline } from 'node:stream/promises';
import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { VISION_IMAGE } from '../../shared/constants/vision';
import { requireSharp } from '../runtime/sharpRuntime';
import type { SubagentResultImage } from '../../shared/contract/subagentResultImage';
import { readSubagentResultImages } from '../../shared/contract/subagentResultImage';
import type { MessageContent } from './loopTypes';
import { getUserConfigDir } from '../config/configPaths';
import { getUserDataPath } from '../platform/appPaths';
import { MANAGED_BROWSER_ARTIFACT_DIR } from '../services/infra/browser/managedBrowserHelpers';
import { getToolScreenshotDir, getToolScreenshotsRoot } from '../tools/utils/toolScreenshotDir';

function contains(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return Boolean(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

async function canonical(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => undefined);
}

async function imageRoots(workspace: string, sessionId: string): Promise<string[]> {
  const [workspaceRoot, configRoot, screenshotRoot, sessionRoot, userData, browserRoot] = await Promise.all([
    canonical(workspace),
    canonical(getUserConfigDir()),
    canonical(getToolScreenshotsRoot()),
    canonical(getToolScreenshotDir(sessionId)),
    canonical(getUserDataPath()),
    canonical(resolve(getUserDataPath(), MANAGED_BROWSER_ARTIFACT_DIR)),
  ]);
  const validScreenshotRoot = configRoot && screenshotRoot === resolve(configRoot, basename(getToolScreenshotsRoot()));
  return [
    ...(workspaceRoot ? [workspaceRoot] : []),
    ...(validScreenshotRoot && screenshotRoot && sessionRoot === resolve(screenshotRoot, basename(getToolScreenshotDir(sessionId))) ? [sessionRoot] : []),
    ...(userData && browserRoot === resolve(userData, MANAGED_BROWSER_ARTIFACT_DIR) ? [browserRoot] : []),
  ];
}

function detectMime(header: Buffer): SubagentResultImage['mimeType'] | undefined {
  if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (/^GIF8[79]a/.test(header.toString('ascii', 0, 6))) return 'image/gif';
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

async function sessionImagePath(sessionId: string, source: string, mime: SubagentResultImage['mimeType']) {
  await mkdir(getUserConfigDir(), { recursive: true });
  const config = await realpath(getUserConfigDir());
  const root = resolve(config, basename(getToolScreenshotsRoot()));
  const directory = resolve(root, basename(getToolScreenshotDir(sessionId)));
  for (const dir of [root, directory]) {
    await mkdir(dir, { recursive: true });
    if (await realpath(dir) !== dir) return;
  }
  const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length);
  const slot = await mkdtemp(resolve(directory, 'result-'));
  if (await realpath(slot) !== slot) return;
  return resolve(slot, `${basename(source, extname(source))}.${extension}`);
}

async function inspectImage(candidate: string, roots: string[], maxBytes?: number, retainFor?: string) {
  try {
    const path = await realpath(candidate);
    if (!roots.some((root) => contains(root, path))) return;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || await realpath(path) !== path) return;
      const current = await lstat(path);
      if (current.dev !== stats.dev || current.ino !== stats.ino) return;
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const mimeType = detectMime(header.subarray(0, bytesRead));
      if (!mimeType) return;
      if (retainFor) {
        const retained = await sessionImagePath(retainFor, path, mimeType);
        if (!retained) return;
        // Copy from the same verified descriptor before worktree teardown.
        await pipeline(file.createReadStream({ start: 0, end: stats.size - 1, autoClose: false }),
          createWriteStream(retained, { flags: 'wx', mode: 0o600 }));
        return { path: retained, mimeType };
      }
      if (maxBytes === undefined) return { path, mimeType };
      if (stats.size > Math.min(maxBytes, VISION_IMAGE.MAX_BYTES)) return;
      const data = Buffer.alloc(stats.size);
      const read = await file.read(data, 0, data.length, 0);
      if (read.bytesRead !== data.length || detectMime(data) !== mimeType) return;
      // Some decoders tolerate missing end markers even in strict mode.
      if (mimeType === 'image/png' && !data.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) return;
      if (mimeType === 'image/jpeg' && data.readUInt16BE(data.length - 2) !== 0xffd9) return;
      if (mimeType === 'image/gif' && data.at(-1) !== 0x3b) return;
      if (mimeType === 'image/webp' && data.readUInt32LE(4) + 8 !== data.length) return;
      const edge = VISION_IMAGE.MAX_EDGE_PX;
      const decoder = requireSharp()(data, { failOn: 'warning', limitInputPixels: edge * edge, animated: true });
      const { width, height } = await decoder.metadata();
      if (width > edge || height > edge) return;
      // Metadata alone cannot validate a damaged pixel stream.
      await decoder.raw().toBuffer();
      return { path, mimeType, data };
    } finally {
      await file.close();
    }
  } catch {
    // Missing, undecodable or changed artifacts must not break parent inference.
  }
}

type ToolOutput = { success: boolean; fromCache?: boolean; outputPath?: string; metadata?: Record<string, unknown> };

export function createSubagentResultImageCollector(workspace: string, sessionId: string) {
  const candidates = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && /\.(png|jpe?g|gif|webp)$/i.test(value)) candidates.add(resolve(workspace, value));
  };
  const addArtifact = (value: unknown) => {
    if (value && typeof value === 'object' && 'path' in value) add(value.path);
  };

  return {
    record(toolName: string, result: ToolOutput) {
      if (!result.success || result.fromCache) return;
      const meta = result.metadata;
      add(result.outputPath);
      add(meta?.outputPath);
      if (toolName === 'image_generate' || toolName === 'screenshot' || meta?.imageBase64Persisted === true) add(meta?.imagePath);
      add(meta?.annotatedPath);
      add(meta?.screenshotPath);
      add(meta?.path);
      addArtifact(meta?.artifact);
      if (Array.isArray(meta?.artifacts)) meta.artifacts.forEach(addArtifact);
      readSubagentResultImages(meta?.images).forEach(addArtifact);
      const snapshot = meta?.computerSurfaceSnapshot;
      if (snapshot && typeof snapshot === 'object' && 'screenshotPath' in snapshot) add(snapshot.screenshotPath);
    },
    async finish(changedFiles: string[], isolated = false): Promise<SubagentResultImage[]> {
      changedFiles.forEach(add);
      if (candidates.size === 0) return [];
      const roots = await imageRoots(workspace, sessionId);
      const worktree = isolated ? await canonical(workspace) : undefined;
      const images = new Map<string, SubagentResultImage>();
      for (const candidate of candidates) {
        const source = await canonical(candidate);
        if (!source || images.has(source)) continue;
        const retain = worktree && contains(worktree, source);
        const image = await inspectImage(source, roots, undefined, retain ? sessionId : undefined);
        if (image) images.set(source, { path: image.path, mimeType: image.mimeType });
      }
      return [...images.values()];
    },
  };
}

export function createSubagentResultVisionProjection(
  workspace: string,
  sessionId: string,
  budget: { bytes: number; images: number },
) {
  let remaining = budget.bytes;
  const seen = new Set<string>();
  let roots: Promise<string[]> | undefined;
  return async (value: unknown): Promise<MessageContent[]> => {
    const parts: MessageContent[] = [];
    for (const ref of readSubagentResultImages(value)) {
      if (remaining <= 0 || seen.size >= budget.images) break;
      if (seen.has(ref.path)) continue;
      roots ??= imageRoots(workspace, sessionId);
      const image = await inspectImage(ref.path, await roots, Math.floor((remaining - 256) / 4) * 3);
      if (!image?.data || seen.has(image.path) || image.mimeType !== ref.mimeType) continue;
      const data = image.data.toString('base64');
      remaining -= data.length + 256;
      seen.add(image.path);
      parts.push(
        { type: 'text', text: `Image returned by a delegated task: ${basename(image.path)}` },
        { type: 'image', source: { type: 'base64', media_type: image.mimeType, data } },
      );
    }
    return parts;
  };
}
