import type { TurnArtifactOwnershipItem } from '@shared/contract/turnTimeline';
import { getFileExtension } from './previewable';

const PROCESS_DIRECTORY_RE = /(?:^|\/)(?:source|sources|tmp|temp|_tmp|_work|inspection|inspect|frames|captures|debug|checks|verify|verification|scratch|intermediates?)(?:\/|$)/i;

const SCRIPT_EXTENSIONS = new Set([
  'py', 'mjs', 'cjs', 'sh', 'bash', 'zsh', 'rb', 'pl', 'swift', 'ps1', 'bat', 'cmd',
]);

const CODE_HELPER_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'log',
]);

const PRIMARY_CREATIVE_EXTENSIONS = new Set([
  'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'xls', 'html', 'htm', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'pdf',
]);

const SUPPORTING_NAME_RE = /^(?:source[-_.]|outline(?:[-_.]|$)|slides?(?:[-_.]?data|[-_.]?spec|[-_.]?plan)?\.json$|raw\d*[-_.]|tmp[-_.]|temp[-_.]|wip[-_.]|scratch[-_.]|draft[-_.]|notes?(?:[-_.]|$)|manifest(?:[-_.]|$)|(?:build|inspect|check|verify|render|make|gen|generate|test|debug|smoke|helper|script)[-_.]|.*[-_](?:source|outline|notes?|raw|tmp|temp|check|verify|inspect|frame|capture|debug|script)\.[a-z0-9]+$)/i;

const PROCESS_FRAME_IMAGE_RE = /^(?:(?:frame|slide|page|check|verify|inspect|shot|screenshot|capture|preview|thumb|thumbnail|render|raw|step|debug)[-_.]?\d*|.*[-_](?:frame|slide|page|check|verify|inspect|shot|screenshot|capture|preview|render)[-_.]?\d*)\.(?:png|jpe?g|webp)$/i;

function normalizedPath(item: TurnArtifactOwnershipItem): string {
  return (item.path || item.label || '').replace(/\\/g, '/').trim();
}

function fileBasename(filePath: string): string {
  const withoutQuery = filePath.split(/[?#]/, 1)[0] || filePath;
  return withoutQuery.split('/').filter(Boolean).pop() || withoutQuery;
}

function dirAndStem(filePath: string): { dir: string; stem: string; ext: string } {
  const clean = filePath.split(/[?#]/, 1)[0] || filePath;
  const slash = clean.lastIndexOf('/');
  const dir = slash >= 0 ? clean.slice(0, slash).toLowerCase() : '';
  const base = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = base.lastIndexOf('.');
  const stem = (dot >= 0 ? base.slice(0, dot) : base).toLowerCase();
  const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
  return { dir, stem, ext };
}

function isDefinitelySupporting(
  item: TurnArtifactOwnershipItem,
  companionDocKeys: ReadonlySet<string>,
  hasRealCreativeOutput: boolean,
): boolean {
  if (item.kind !== 'file') return false;
  const path = normalizedPath(item);
  if (!path) return false;
  const base = fileBasename(path);
  const ext = getFileExtension(path);

  if (PROCESS_DIRECTORY_RE.test(path)) return true;
  if (SCRIPT_EXTENSIONS.has(ext)) return true;
  if (PROCESS_FRAME_IMAGE_RE.test(base)) return true;
  if (SUPPORTING_NAME_RE.test(base)) return true;

  // 同目录存在同名演示稿/文档（如 internal.pptx / slides-v2.pptx）时，自动转换出的同名 .pdf 归入过程参考文件。
  if (ext === 'pdf') {
    const { dir, stem } = dirAndStem(path);
    if (companionDocKeys.has(`${dir}\u0000${stem}`)) return true;
  }

  // 当本轮已有正式创意成品（PPTX/HTML/视频/图片等）时，中间 JSON/JS 辅助数据文件降级为过程文件。
  if (hasRealCreativeOutput && CODE_HELPER_EXTENSIONS.has(ext)) return true;

  return false;
}

export interface ClassifiedDeliverables {
  primary: TurnArtifactOwnershipItem[];
  supporting: TurnArtifactOwnershipItem[];
}

/**
 * 将同轮文件产物区分为「正式交付物」与「过程/参考文件」（NEO-062 / NEO-078 / NEO-088 / NEO-090）：
 * - 源笔记副本（source-*）、制作提纲（outline.*）、脚本（*.py / build-*.mjs）、过程帧（frame_*.png / check_*.png）、
 *   以及与同名 .pptx/.docx 并存的临时转换 .pdf 归入 supporting，默认收起且不提供「发布这一版」。
 * - 若整轮并非失败态且分类后 primary 为空，仅在非脚本/非过程帧的文档场景下保留原列表，避免把单文档任务藏空。
 */
export function classifyDeliverableItems(
  items: TurnArtifactOwnershipItem[],
  options: { turnFailed?: boolean } = {},
): ClassifiedDeliverables {
  const companionDocKeys = new Set<string>();
  let hasRealCreativeOutput = false;

  for (const item of items) {
    if (item.kind !== 'file') continue;
    const path = normalizedPath(item);
    const { dir, stem, ext } = dirAndStem(path);
    if (ext === 'pptx' || ext === 'ppt' || ext === 'docx' || ext === 'doc') {
      companionDocKeys.add(`${dir}\u0000${stem}`);
    }
    if (PRIMARY_CREATIVE_EXTENSIONS.has(ext) && !PROCESS_DIRECTORY_RE.test(path) && !PROCESS_FRAME_IMAGE_RE.test(fileBasename(path))) {
      hasRealCreativeOutput = true;
    }
  }

  const primary: TurnArtifactOwnershipItem[] = [];
  const supporting: TurnArtifactOwnershipItem[] = [];

  for (const item of items) {
    if (isDefinitelySupporting(item, companionDocKeys, hasRealCreativeOutput)) {
      supporting.push(item);
    } else {
      primary.push(item);
    }
  }

  // 成功轮次如果唯一交付物本身就是文档/提纲（非脚本、非过程目录、非过程帧），保留在主区。
  if (primary.length === 0 && !options.turnFailed && supporting.length > 0) {
    const fallbackPrimary: TurnArtifactOwnershipItem[] = [];
    const remainingSupporting: TurnArtifactOwnershipItem[] = [];
    for (const item of supporting) {
      const path = normalizedPath(item);
      const ext = getFileExtension(path);
      if (
        item.kind === 'file'
        && !SCRIPT_EXTENSIONS.has(ext)
        && !PROCESS_DIRECTORY_RE.test(path)
        && !PROCESS_FRAME_IMAGE_RE.test(fileBasename(path))
      ) {
        fallbackPrimary.push(item);
      } else {
        remainingSupporting.push(item);
      }
    }
    if (fallbackPrimary.length > 0) {
      return { primary: fallbackPrimary, supporting: remainingSupporting };
    }
  }

  return { primary, supporting };
}
